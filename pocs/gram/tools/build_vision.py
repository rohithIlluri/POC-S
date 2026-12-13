"""Build Gram's on-device photo recogniser.

Pipeline: export the OpenCLIP ViT-B/32 (LAION-400M) image encoder to ONNX, quantise
its MatMul/Gemm weights to int8 per output channel (weight-only: activations stay
float, which keeps accuracy equal to fp32 — dynamic activation quantisation lost
~13 points top-1 on Food-101), split it into < 50 MB parts, and precompute one
prompt-ensembled text embedding per class.

Outputs (into OUT_DIR, normally web/model/):
  clip-image-w8.onnx.partN     image encoder, split < 50 MB (GitHub/Vercel friendly)
  text.bin                     one L2-normalised 512-d float32 row per class (prompt-ensembled)
  classes.json                 class ids in row order + model metadata

Usage: python build_vision.py WEIGHTS.pt OUT_DIR
  WEIGHTS: https://github.com/mlfoundations/open_clip/releases/download/v0.2-weights/vit_b_32-quickgelu-laion400m_e32-46683a32.pt
Needs: torch, open_clip_torch, onnx, onnxruntime.
"""
import json, os, sys, hashlib
import numpy as np, torch, open_clip, onnx
from onnx import numpy_helper, helper

HERE = os.path.dirname(os.path.abspath(__file__))
TEMPLATES = [
    'a photo of {}, a type of food.',
    'a photo of {}.',
    'a close-up photo of {}.',
    'a photo of a plate of {}.',
    'a phone photo of {} on a table.',
    'a top-down photo of {}.',
    'a photo of {} served at a restaurant.',
    'homemade {}.',
]
NEG_TEMPLATES = ['a photo of {}.', 'a close-up photo of {}.', 'a phone photo of {}.']
PART = 45 * 1024 * 1024


def text_embeddings(model, tokenizer, classes):
    rows = []
    with torch.no_grad():
        for cid, names in classes:
            tpl = NEG_TEMPLATES if cid.startswith('!') else TEMPLATES
            prompts = [t.format(n) for n in names for t in tpl]
            e = model.encode_text(tokenizer(prompts)).float()
            e = e / e.norm(dim=-1, keepdim=True)
            m = e.mean(0)
            rows.append((m / m.norm()).numpy())
    return np.stack(rows).astype('<f4')


class ImageEncoder(torch.nn.Module):
    def __init__(self, m):
        super().__init__(); self.m = m

    def forward(self, x):  # [N,3,224,224] normalised pixels -> L2-normalised embedding
        f = self.m.encode_image(x)
        return f / f.norm(dim=-1, keepdim=True)


def export_image(model, path):
    x = torch.randn(1, 3, 224, 224)
    torch.onnx.export(ImageEncoder(model), x, path, input_names=['pixels'], output_names=['embedding'],
                      dynamic_axes={'pixels': {0: 'n'}, 'embedding': {0: 'n'}}, opset_version=17, dynamo=False)


def weight_quantise(src, dst):
    """int8 weights + DequantizeLinear (per output channel, symmetric) for every large MatMul/Gemm."""
    m = onnx.load(src); g = m.graph
    inits = {i.name: i for i in g.initializer}
    users = {}
    for n in g.node:
        for i in n.input: users.setdefault(i, []).append(n)
    dqs = []
    for n in list(g.node):
        if n.op_type not in ('MatMul', 'Gemm'): continue
        b = n.input[1]
        if b not in inits or len(users[b]) != 1: continue
        W = numpy_helper.to_array(inits[b]).astype(np.float32)
        if W.ndim != 2 or W.size < 4096: continue
        axis = 0 if (n.op_type == 'Gemm' and any(a.name == 'transB' and a.i == 1 for a in n.attribute)) else 1
        s = np.abs(W).max(axis=1 - axis) / 127.0
        s[s == 0] = 1e-8
        q = np.clip(np.round(W / (s[None, :] if axis == 1 else s[:, None])), -127, 127).astype(np.int8)
        g.initializer.remove(inits[b])
        g.initializer.extend([numpy_helper.from_array(q, b + '_q'), numpy_helper.from_array(s.astype(np.float32), b + '_s')])
        dqs.append(helper.make_node('DequantizeLinear', [b + '_q', b + '_s'], [b], axis=axis, name=b + '_dq'))
    for d in dqs: g.node.insert(0, d)
    onnx.save(m, dst)
    return len(dqs)


def main():
    weights, out = sys.argv[1], sys.argv[2]
    os.makedirs(out, exist_ok=True)
    classes = json.load(open(os.path.join(HERE, 'photo-classes.json')))['classes']
    model, _, _ = open_clip.create_model_and_transforms('ViT-B-32-quickgelu', pretrained=weights)
    model.eval()
    tok = open_clip.get_tokenizer('ViT-B-32-quickgelu')
    T = text_embeddings(model, tok, classes)
    T.tofile(os.path.join(out, 'text.bin'))
    tmp = os.path.join(out, '_fp32.onnx'); q = os.path.join(out, '_w8.onnx')
    export_image(model, tmp)
    print('quantised layers', weight_quantise(tmp, q))
    blob = open(q, 'rb').read()
    os.remove(tmp); os.remove(q)
    parts = []
    for i in range(0, len(blob), PART):
        name = f'clip-image-w8.onnx.part{i // PART}'
        open(os.path.join(out, name), 'wb').write(blob[i:i + PART])
        parts.append(name)
    meta = {
        'model': 'OpenCLIP ViT-B-32-quickgelu laion400m_e32 image encoder, int8 weight-only',
        'license': 'MIT (OpenCLIP code and weights)',
        'input': {'size': 224, 'mean': [0.48145466, 0.4578275, 0.40821073], 'std': [0.26862954, 0.26130258, 0.27577711]},
        'dim': int(T.shape[1]),
        'scale': float(model.logit_scale.exp().item()),
        'parts': parts,
        'bytes': sum(os.path.getsize(os.path.join(out, p)) for p in parts),
        'sha256': hashlib.sha256(blob).hexdigest(),
        'classes': [c for c, _ in classes],
    }
    json.dump(meta, open(os.path.join(out, 'classes.json'), 'w'), indent=0)
    print('classes', len(classes), 'parts', parts, 'scale', meta['scale'])


if __name__ == '__main__':
    main()
