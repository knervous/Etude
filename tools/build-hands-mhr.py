"""
Builds Etude's left and right piano hands (`public/hand.glb`) in Blender from the MHR body model
(Momentum Human Rig, Meta Platforms, Apache License 2.0: https://github.com/facebookresearch/MHR).

What is taken from MHR: the rest-pose surface of the right hand and lower forearm (LOD0), its joint centres,
its skin weights and the flexion axes of its finger joints. What is ours: the skeleton (bone set, hierarchy,
names and frames), the forearm twist split, the weight remapping to four influences, the nail and forearm-fade
vertex colours, the mirrored left hand, and everything that drives it (src/hands). Changes to MHR's data are
listed in public/third-party-notices.txt.

Run:
  blender --background --factory-startup --python tools/build-hands-mhr.py -- \
      --mhr .sources/mhr --out public/hand.glb [--render <dir>]

Inputs in --mhr (from https://github.com/facebookresearch/MHR/releases/tag/v1.2.2):
  mhr-assets-v1-common.zip (rig.npz) and lod0-mesh.npz (base_shape, faces, skin_indices, skin_weights from
  mhr-assets-v1-lod0.zip's lod0.npz).

Frames (Blender, metres; the glTF export turns Blender (X, Y, Z) into three.js (X, Z, -Y)):
  origin : the wrist joint centre (MHR r_wrist)
  +X     : ulnar on the right hand, radial on the left (rising pitch on the keyboard)
  +Y     : distal (towards the fallboard)
  +Z     : dorsal (up from the keys)
Bone frames on both hands: local +Y along the bone, local +Z palmar, local +X = Y x Z, so a positive rotation
about local +X flexes a joint towards the palm on either hand. Finger flexion axes are MHR's (data-fitted,
slightly oblique), re-signed to that convention.
"""

import argparse
import io
import math
import os
import sys
import zipfile

import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector

# ---------------------------------------------------------------------------------------------------------------
# Skeleton: our bones, their head/tail joints in MHR, parents, and which MHR joint's frame gives the flex axis.

BONES = [
    # name, parent, head joint, tail joint, MHR joint whose local Z is the flexion axis (None: by geometry)
    ('forearm', None, 'r_lowarm', 'r_lowarm_twist3_proc', None),
    ('forearm_twist', 'forearm', 'r_lowarm_twist3_proc', 'r_wrist', None),
    ('wrist_twist', 'forearm_twist', 'r_wrist', '+wrist_tip', None),
    ('wrist', 'wrist_twist', 'r_wrist', 'r_middle1', None),
    ('thumb_cmc', 'wrist', 'r_thumb1', 'r_thumb2', 'r_thumb2'),
    ('thumb_mcp', 'thumb_cmc', 'r_thumb2', 'r_thumb3', 'r_thumb2'),
    ('thumb_ip', 'thumb_mcp', 'r_thumb3', 'r_thumb_null', 'r_thumb3'),
    ('index_prox', 'wrist', 'r_index1', 'r_index2', 'r_index1'),
    ('index_midd', 'index_prox', 'r_index2', 'r_index3', 'r_index2'),
    ('index_dist', 'index_midd', 'r_index3', 'r_index_null', 'r_index3'),
    ('midd_prox', 'wrist', 'r_middle1', 'r_middle2', 'r_middle1'),
    ('midd_midd', 'midd_prox', 'r_middle2', 'r_middle3', 'r_middle2'),
    ('midd_dist', 'midd_midd', 'r_middle3', 'r_middle_null', 'r_middle3'),
    ('ring_prox', 'wrist', 'r_ring1', 'r_ring2', 'r_ring1'),
    ('ring_midd', 'ring_prox', 'r_ring2', 'r_ring3', 'r_ring2'),
    ('ring_dist', 'ring_midd', 'r_ring3', 'r_ring_null', 'r_ring3'),
    ('pinky_meta', 'wrist', 'r_pinky0', 'r_pinky1', 'r_pinky0'),
    ('pinky_prox', 'pinky_meta', 'r_pinky1', 'r_pinky2', 'r_pinky1'),
    ('pinky_midd', 'pinky_prox', 'r_pinky2', 'r_pinky3', 'r_pinky2'),
    ('pinky_dist', 'pinky_midd', 'r_pinky3', 'r_pinky_null', 'r_pinky3'),
]

# MHR skin joints -> our bones (with shares). MHR twists its forearm skin linearly, 0.2 / 0.4 / 0.6 / 0.8 / 1.0 of
# the forearm's rotation at its twist joints (20 % ... 100 % of the way to the wrist). forearm_twist (at 60 %)
# turns 0.6 of it and wrist_twist the rest (src/hands/arm.ts), so these shares give the same 0.2 ... 1.0.
WEIGHT_MAP = {
    'r_wrist': {'wrist': 1.0},
    'r_wrist_twist': {'wrist_twist': 1.0},
    'r_lowarm_twist4_proc': {'wrist_twist': 0.5, 'forearm_twist': 0.5},
    'r_lowarm_twist3_proc': {'forearm_twist': 1.0},
    'r_lowarm_twist2_proc': {'forearm_twist': 2 / 3, 'forearm': 1 / 3},
    'r_lowarm_twist1_proc': {'forearm_twist': 1 / 3, 'forearm': 2 / 3},
    'r_lowarm': {'forearm': 1.0},
    'r_thumb0': {'wrist': 1.0},
    'r_thumb1': {'thumb_cmc': 1.0},
    'r_thumb2': {'thumb_mcp': 1.0},
    'r_thumb3': {'thumb_ip': 1.0},
    'r_thumb_null': {'thumb_ip': 1.0},
    'r_pinky0': {'pinky_meta': 1.0},
    'r_pinky1': {'pinky_prox': 1.0},
    'r_pinky2': {'pinky_midd': 1.0},
    'r_pinky3': {'pinky_dist': 1.0},
    'r_pinky_null': {'pinky_dist': 1.0},
}
for f, ours in (('index', 'index'), ('middle', 'midd'), ('ring', 'ring')):
    WEIGHT_MAP[f'r_{f}1'] = {f'{ours}_prox': 1.0}
    WEIGHT_MAP[f'r_{f}2'] = {f'{ours}_midd': 1.0}
    WEIGHT_MAP[f'r_{f}3'] = {f'{ours}_dist': 1.0}
    WEIGHT_MAP[f'r_{f}_null'] = {f'{ours}_dist': 1.0}

FINGER_DIST = {1: 'thumb_ip', 2: 'index_dist', 3: 'midd_dist', 4: 'ring_dist', 5: 'pinky_dist'}

# How much forearm to keep behind the wrist joint, and where it fades out (mm).
KEEP_BEHIND = 235.0
FADE = (-150.0, -225.0)


def quat_xyzw(a):
    return Quaternion((float(a[3]), float(a[0]), float(a[1]), float(a[2])))


def load_mhr(mhr_dir):
    rig = np.load(io.BytesIO(zipfile.ZipFile(os.path.join(mhr_dir, 'mhr-assets-v1-common.zip')).read('rig.npz')), allow_pickle=False)
    names = [str(n) for n in rig['joint_names']]
    par = rig['joint_parents']
    off = rig['joint_offsets']
    pre = rig['joint_prerotations']
    world = [None] * len(names)
    for j in range(len(names)):
        local = Matrix.Translation(Vector(off[j].tolist())) @ quat_xyzw(pre[j]).to_matrix().to_4x4()
        world[j] = local if par[j] < 0 else world[par[j]] @ local
    mesh = np.load(os.path.join(mhr_dir, 'lod0-mesh.npz'), allow_pickle=False)
    V = mesh['base_shape'].astype(np.float64).reshape(-1, 3) * 10.0  # cm -> mm
    F = mesh['faces'].reshape(-1, 3)
    return names, world, V, F, mesh['skin_indices'], mesh['skin_weights']


def hand_frame(names, world):
    J = {n: i for i, n in enumerate(names)}
    P = lambda n: np.array(world[J[n]].to_translation()) * 10.0
    wr = P('r_wrist')
    y = P('r_middle1') - wr
    y /= np.linalg.norm(y)
    x = P('r_pinky1') - P('r_index1')
    x -= y * x.dot(y)
    x /= np.linalg.norm(x)
    z = np.cross(x, y)
    return wr, np.stack([x, y, z])


def build_right(names, world, V, F, si, sw):
    """Right hand data in the hand frame (mm): vertices, faces, per-vertex {bone: weight}, joints, flex axes."""
    J = {n: i for i, n in enumerate(names)}
    wr, R = hand_frame(names, world)
    to_hand = lambda p: R @ (np.asarray(p) - wr)
    joints = {n: to_hand(np.array(world[J[n]].to_translation()) * 10.0) for n in names if n.startswith('r_')}
    joints['+wrist_tip'] = joints['r_wrist'] + np.array([0.0, 15.0, 0.0])
    # MHR's local Z axis of each joint frame (its flexion parameter axis), in the hand frame.
    zaxis = {n: R @ np.array(world[J[n]].to_3x3().col[2]) for n in names if n.startswith('r_')}

    L = (V - wr) @ R.T
    # Remap weights vertex by vertex (vectorised per MHR joint).
    ours = [b[0] for b in BONES]
    W = np.zeros((len(V), len(ours)))
    for k in range(si.shape[1]):
        for mhr, shares in WEIGHT_MAP.items():
            m = si[:, k] == J[mhr]
            if not m.any():
                continue
            for bone, s in shares.items():
                W[m, ours.index(bone)] += sw[m, k] * s
    total = W.sum(1)
    keep = (total > 0.5) & (L[:, 1] > -KEEP_BEHIND)
    # Everything else the kept vertices were weighted to (upper-arm twist) goes to the forearm.
    W[:, ours.index('forearm')] += np.maximum(0.0, 1.0 - total)
    # At most four influences, renormalised.
    top = np.argsort(-W, axis=1)[:, :4]
    W4 = np.zeros_like(W)
    rows = np.arange(len(V))[:, None]
    W4[rows, top] = W[rows, top]
    W4[W4 < 0.005] = 0.0
    W4 /= np.maximum(W4.sum(1, keepdims=True), 1e-9)

    ids = np.nonzero(keep)[0]
    remap = -np.ones(len(V), int)
    remap[ids] = np.arange(len(ids))
    faces = [tuple(int(remap[i]) for i in f) for f in F if keep[f].all()]
    used = np.zeros(len(ids), bool)
    for f in faces:
        used[list(f)] = True
    return {
        'verts': L[ids],
        'faces': faces,
        'weights': W4[ids],
        'joints': joints,
        'zaxis': zaxis,
        'bones': ours,
    }


def bone_frames(data, side):
    """Head, tail and an orthonormal frame (x, y, z as columns) per bone, in mm, for one side."""
    sx = 1.0 if side == 'right' else -1.0
    mir = np.array([sx, 1.0, 1.0])
    J = data['joints']
    out = {}
    palm = np.array([sx * 12.0, 60.0, -30.0])  # a point in the palm, palmar side: where the thumb pad heads
    for name, parent, h, t, axis_joint in BONES:
        head = J[h] * mir
        tail = J[t] * mir
        y = tail - head
        y /= np.linalg.norm(y)
        if axis_joint is None:
            # Forearm and wrist: palmar is the hand's -Z.
            zhint = np.array([0.0, 0.0, -1.0])
            z = zhint - y * zhint.dot(y)
            z /= np.linalg.norm(z)
            x = np.cross(y, z)
        else:
            x = data['zaxis'][axis_joint] * mir
            x -= y * x.dot(y)
            x /= np.linalg.norm(x)
            z = np.cross(x, y)
            # Flexion (+X) must turn the bone towards the palm: fingers towards -Z of the hand, the thumb's
            # bones towards the palm.
            want = (palm - head) if name.startswith('thumb') else np.array([0.0, 0.0, -1.0])
            if z.dot(want) < 0:
                x = -x
                z = np.cross(x, y)
        out[name] = (head, tail, np.stack([x, y, z], axis=1), parent)
    return out


def nail_and_fade(verts_mm, weights, bones, frames):
    """RGBA per vertex: white skin, a nail tint on each fingertip's back, alpha fading out the forearm."""
    rgba = np.ones((len(verts_mm), 4))
    for f, dist in FINGER_DIST.items():
        bi = bones.index(dist)
        head, tail, M, _ = frames[dist]
        length = np.linalg.norm(tail - head)
        local = (verts_mm - head) @ M  # columns x, y, z
        w = weights[:, bi]
        sel = w > 0.85
        if not sel.any():
            continue
        lx, ly, lz = local[:, 0], local[:, 1], local[:, 2]
        top = -lz  # dorsal height
        dmax = np.percentile(top[sel], 98)
        half = np.percentile(np.abs(lx[sel]), 96)
        along = ly / length
        u = np.clip((along - 0.28) / 0.22, 0, 1) * np.clip((1.06 - along) / 0.1, 0, 1)
        v = np.clip((top / dmax - 0.35) / 0.25, 0, 1)
        s = np.clip((1.0 - np.abs(lx) / (0.78 * half)) / 0.25, 0, 1)
        nail = np.where(sel, u * v * s, 0.0)
        nail = nail * nail * (3 - 2 * nail)
        rgba[:, 0] -= 0.02 * nail
        rgba[:, 1] -= 0.10 * nail
        rgba[:, 2] -= 0.07 * nail
    y = verts_mm[:, 1]
    a = np.clip((y - FADE[1]) / (FADE[0] - FADE[1]), 0, 1)
    rgba[:, 3] = a * a * (3 - 2 * a)
    return rgba


def build_side(side, data, mat):
    sx = 1.0 if side == 'right' else -1.0
    pfx = 'R_' if side == 'right' else 'L_'
    frames = bone_frames(data, side)
    mm = 0.001

    arm_data = bpy.data.armatures.new(f'{side}_armature')
    arm_obj = bpy.data.objects.new(f'{side}_hand_rig', arm_data)
    bpy.context.collection.objects.link(arm_obj)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm_data.edit_bones
    for name, parent, *_ in BONES:
        head, tail, M, _p = frames[name]
        b = eb.new(pfx + name)
        b.head = Vector(head * mm)
        b.tail = Vector(tail * mm)
        if parent:
            b.parent = eb[pfx + parent]
            b.use_connect = False
        x, y, z = (Vector(M[:, i]) for i in range(3))
        h = Vector(head * mm)
        b.matrix = Matrix(((x.x, y.x, z.x, h.x), (x.y, y.y, z.y, h.y), (x.z, y.z, z.z, h.z), (0, 0, 0, 1)))
        b.length = float(np.linalg.norm(tail - head)) * mm
    bpy.ops.object.mode_set(mode='OBJECT')

    verts = data['verts'] * np.array([sx, 1.0, 1.0])
    faces = data['faces'] if sx > 0 else [tuple(reversed(f)) for f in data['faces']]
    me = bpy.data.meshes.new(f'{side}_hand_mesh')
    me.from_pydata([tuple(v * mm) for v in verts], [], faces)
    me.update()
    for p in me.polygons:
        p.use_smooth = True
    ob = bpy.data.objects.new(f'{side}_hand_mesh', me)
    bpy.context.collection.objects.link(ob)
    ob.parent = arm_obj
    mod = ob.modifiers.new('Armature', 'ARMATURE')
    mod.object = arm_obj
    for bi, name in enumerate(data['bones']):
        vg = ob.vertex_groups.new(name=pfx + name)
        col = data['weights'][:, bi]
        for vi in np.nonzero(col > 0)[0]:
            vg.add([int(vi)], float(col[vi]), 'REPLACE')
    rgba = nail_and_fade(verts, data['weights'], data['bones'], frames)
    attr = me.color_attributes.new(name='SkinTint', type='FLOAT_COLOR', domain='POINT')
    for i, c in enumerate(rgba):
        attr.data[i].color = tuple(float(v) for v in c)
    ob.data.materials.append(mat)
    return arm_obj, ob


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument('--mhr', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '.sources', 'mhr'))
    ap.add_argument('--out', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'hand.glb'))
    args = ap.parse_args(argv)

    names, world, V, F, si, sw = load_mhr(args.mhr)
    data = build_right(names, world, V, F, si, sw)
    print(f"right hand: {len(data['verts'])} verts, {len(data['faces'])} tris")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    mat = bpy.data.materials.new('HandSkin')
    for side in ('left', 'right'):
        build_side(side, data, mat)
    bpy.ops.export_scene.gltf(
        filepath=os.path.abspath(args.out),
        export_format='GLB',
        export_yup=True,
        export_skins=True,
        export_def_bones=True,
        export_normals=True,
        export_materials='EXPORT',
        export_vertex_color='NAME',
        export_vertex_color_name='SkinTint',
        export_texcoords=False,
        export_morph=False,
        export_copyright='Derived from MHR (Momentum Human Rig) by Meta Platforms, Inc. and affiliates, Apache License 2.0; adapted for Etude',
        export_apply=False,
    )
    print('exported', os.path.abspath(args.out), round(os.path.getsize(os.path.abspath(args.out)) / 1024), 'KB')


if __name__ == '__main__':
    main()
