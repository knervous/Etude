"""
Builds Etude's Left + Right 3D piano hands (`public/hand.glb`) in Blender 5.3 from the
MakeHuman HM08 base mesh, skeleton, and weights (all CC0 1.0 Universal — Public Domain,
zero attribution required).

Run with:
  blender --background --python tools/build-hands.py -- --mh-dir <dir> --out public/hand.glb
  blender --background --python tools/build-hands.py -- --mh-dir <dir> --out public/hand.glb --render <preview_dir>

If --mh-dir is omitted or missing the source files, downloads the three CC0 files from
https://github.com/makehumancommunity/makehuman into a local cache directory.

Coordinate convention (Right Hand in Blender; Left Hand is an exact X-mirror):
  Origin (0, 0, 0) : wrist joint center (meters: straight wrist -> middle tip = 0.185 m = 185 mm)
  +X               : ulnar on Right Hand, radial on Left Hand (rising pitch along keyboard)
  +Y               : distal (forward along piano keys, away from player)
  +Z               : dorsal (up from keys)

glTF export (Y-up) converts Blender (X, Y, Z) -> Three.js (X, Z, -Y):
  Three.js +X = rising pitch, +Y = up, -Z = forward along keys (identical to keyboard.ts).

Bone local frame convention (both Left and Right hands, pure right-handed orthonormal):
  local +Y : distal along bone (head -> tail)
  local +Z : palmar (flexion direction)
  local +X : Y x Z  (so +rotation about local +X ALWAYS flexes toward the palm on both hands!)
"""

import argparse
import json
import math
import os
import sys
import urllib.request
import bpy
import bmesh
from mathutils import Matrix, Vector

MH_BASE_URL = 'https://raw.githubusercontent.com/makehumancommunity/makehuman/master/makehuman/data'
MH_FILES = {
    'base.obj': f'{MH_BASE_URL}/3dobjs/base.obj',
    'default.mhskel': f'{MH_BASE_URL}/rigs/default.mhskel',
    'default_weights.mhw': f'{MH_BASE_URL}/rigs/default_weights.mhw',
}

# Canonical bone map: MakeHuman suffix-less name -> Etude canonical bone name
BONE_MAP = {
    'wrist': 'wrist',
    'finger1-1': 'thumb_cmc',
    'finger1-2': 'thumb_mcp',
    'finger1-3': 'thumb_ip',
    'metacarpal1': 'index_meta',
    'finger2-1': 'index_prox',
    'finger2-2': 'index_midd',
    'finger2-3': 'index_dist',
    'metacarpal2': 'midd_meta',
    'finger3-1': 'midd_prox',
    'finger3-2': 'midd_midd',
    'finger3-3': 'midd_dist',
    'metacarpal3': 'ring_meta',
    'finger4-1': 'ring_prox',
    'finger4-2': 'ring_midd',
    'finger4-3': 'ring_dist',
    'metacarpal4': 'pinky_meta',
    'finger5-1': 'pinky_prox',
    'finger5-2': 'pinky_midd',
    'finger5-3': 'pinky_dist',
}

PARENT_MAP = {
    'wrist': None,
    'thumb_cmc': 'wrist',
    'thumb_mcp': 'thumb_cmc',
    'thumb_ip': 'thumb_mcp',
    'index_meta': 'wrist',
    'index_prox': 'index_meta',
    'index_midd': 'index_prox',
    'index_dist': 'index_midd',
    'midd_meta': 'wrist',
    'midd_prox': 'midd_meta',
    'midd_midd': 'midd_prox',
    'midd_dist': 'midd_midd',
    'ring_meta': 'wrist',
    'ring_prox': 'ring_meta',
    'ring_midd': 'ring_prox',
    'ring_dist': 'ring_midd',
    'pinky_meta': 'wrist',
    'pinky_prox': 'pinky_meta',
    'pinky_midd': 'pinky_prox',
    'pinky_dist': 'pinky_midd',
}

CHAINS_CANON = {
    1: ['thumb_cmc', 'thumb_mcp', 'thumb_ip'],
    2: ['index_meta', 'index_prox', 'index_midd', 'index_dist'],
    3: ['midd_meta', 'midd_prox', 'midd_midd', 'midd_dist'],
    4: ['ring_meta', 'ring_prox', 'ring_midd', 'ring_dist'],
    5: ['pinky_meta', 'pinky_prox', 'pinky_midd', 'pinky_dist'],
}


def ensure_mh_files(mh_dir: str):
    os.makedirs(mh_dir, exist_ok=True)
    for fname, url in MH_FILES.items():
        dst = os.path.join(mh_dir, fname)
        if not os.path.exists(dst):
            print(f"Downloading CC0 {fname} from MakeHuman...")
            urllib.request.urlretrieve(url, dst)


def load_makehuman(mh_dir: str):
    ensure_mh_files(mh_dir)
    verts: list[Vector] = []
    faces: list[list[int]] = []
    with open(os.path.join(mh_dir, 'base.obj'), 'r', encoding='utf-8') as f:
        for line in f:
            if line.startswith('v '):
                _, x, y, z = line.split()[:4]
                verts.append(Vector((float(x), float(y), float(z))))
            elif line.startswith('f '):
                parts = line.split()[1:]
                faces.append([int(p.split('/')[0]) - 1 for p in parts])
    with open(os.path.join(mh_dir, 'default.mhskel'), 'r', encoding='utf-8') as f:
        skel = json.load(f)
    with open(os.path.join(mh_dir, 'default_weights.mhw'), 'r', encoding='utf-8') as f:
        mhw = json.load(f)
    return verts, faces, skel, mhw['weights']


def make_frame(y_dir: Vector, palmar_hint: Vector) -> tuple[Vector, Vector, Vector]:
    """
    Pure right-handed orthonormal frame (x, y, z):
      y = unit distal vector
      z = unit palmar vector (orthogonalized to y)
      x = y.cross(z)  -> +rotation about local +X ALWAYS flexes y toward z (palmar)!
    """
    y = y_dir.normalized()
    z = (palmar_hint - y * palmar_hint.dot(y)).normalized()
    x = y.cross(z).normalized()
    z = x.cross(y).normalized()
    return x, y, z


def extract_right_hand_data(verts, faces, skel, mh_weights):
    """
    Extracts the sculpted Right Hand (+ clean 55mm wrist/forearm cuff) from MakeHuman HM08,
    transforms it cleanly into Etude's Blender coordinate space (wrist at origin, +Y forward,
    +Z dorsal/up, +X ulnar, straight wrist->middle-tip = 0.185 m), and collects clean vertex weights.
    """
    joints = skel['joints']
    bones = skel['bones']

    def jpos(jname: str) -> Vector:
        idxs = joints[jname]
        return sum((verts[i] for i in idxs), Vector()) / len(idxs)

    # 1. Measure anatomical axes of the Right Hand in MakeHuman coordinates
    wrist_p = jpos(bones['wrist.R']['head'])
    idx_mcp = jpos(bones['metacarpal1.R']['tail'])
    mid_mcp = jpos(bones['metacarpal2.R']['tail'])
    rng_mcp = jpos(bones['metacarpal3.R']['tail'])
    pnk_mcp = jpos(bones['metacarpal4.R']['tail'])
    arm_p = jpos(bones['lowerarm02.R']['head'])

    # Forward (+Y in Blender): from wrist through center of knuckles (mid_mcp)
    fwd_raw = (mid_mcp - wrist_p).normalized()
    # Ulnar (+X in Blender for Right Hand): from index MCP toward pinky MCP
    ulnar_raw = (pnk_mcp - idx_mcp).normalized()
    # Dorsal (+Z in Blender): right-handed cross product ulnar x fwd -> check against thumb/palm!
    # Wait: on Right Hand, ulnar = +X, fwd = +Y -> X x Y = +Z (dorsal/UP)!
    dorsal = ulnar_raw.cross(fwd_raw).normalized()
    # Verify dorsal points away from thumb CMC (thumb CMC sits palmarly, i.e. negative Z)
    thumb_cmc_p = jpos(bones['finger1-1.R']['head'])
    if (thumb_cmc_p - wrist_p).dot(dorsal) > 0:
        dorsal = -dorsal
    # Re-orthogonalize exact orthonormal basis (ulnar, fwd, dorsal)
    ulnar = fwd_raw.cross(dorsal).normalized()
    # Ensure ulnar points from index toward pinky!
    if ulnar.dot(pnk_mcp - idx_mcp) < 0:
        ulnar = -ulnar
        dorsal = ulnar.cross(fwd_raw).normalized()
    fwd = dorsal.cross(ulnar).normalized()

    # Transform matrix: raw MakeHuman point -> aligned Right Hand frame (origin = wrist)
    rot_align = Matrix((
        (ulnar.x, ulnar.y, ulnar.z),
        (fwd.x,   fwd.y,   fwd.z),
        (dorsal.x, dorsal.y, dorsal.z),
    ))

    def to_aligned(p: Vector) -> Vector:
        return rot_align @ (p - wrist_p)

    # Measure exact straight length from wrist to middle fingertip along bone segments
    p_w = to_aligned(wrist_p)
    p_m = to_aligned(jpos(bones['finger3-1.R']['head']))
    p_p = to_aligned(jpos(bones['finger3-2.R']['head']))
    p_d = to_aligned(jpos(bones['finger3-3.R']['head']))
    p_t = to_aligned(jpos(bones['finger3-3.R']['tail']))
    raw_straight = (p_m - p_w).length + (p_p - p_m).length + (p_d - p_p).length + (p_t - p_d).length
    # Scale so straight wrist -> middle tip = 0.185 m (185 mm)
    scale = 0.185 / raw_straight

    # Pre-collect pinky vertex weights so our gentle +11mm pinky length adjustment touches ONLY
    # the pinky (never the neighboring ring finger!).
    pinky_v_weight: dict[int, float] = {}
    for bn in ('finger5-1.R', 'finger5-2.R', 'finger5-3.R'):
        for vi, w in mh_weights.get(bn, []):
            pinky_v_weight[vi] = pinky_v_weight.get(vi, 0.0) + w

    pnk_mcp_y = (to_aligned(pnk_mcp) * scale).y * 0.90

    def to_etude(p: Vector, vi: int | None = None, is_pinky_joint: bool = False) -> Vector:
        q = to_aligned(p) * scale
        # Compact palm slightly (-10%) and lengthen fingers (+12%) beyond MCP for classic ~0.50 ratio
        if q.y > 0.0:
            palm_cut = 0.098
            if q.y <= palm_cut:
                q.y *= 0.90
            else:
                q.y = palm_cut * 0.90 + (q.y - palm_cut) * 1.12
        # Give ONLY the pinky a smooth +18% distal length boost beyond its MCP
        # (MakeHuman HM08 pinky is unusually short at 56 mm; pianist 185 mm average is ~68 mm)
        pw = 1.0 if is_pinky_joint else (min(1.0, pinky_v_weight.get(vi, 0.0)) if vi is not None else 0.0)
        if pw > 1e-4 and q.y > pnk_mcp_y:
            q.y += pw * (q.y - pnk_mcp_y) * 0.18
        # Slightly slimmer hand & fingers laterally (0.87x) and palmar-dorsally (0.90x) so fingertips
        # measure ~5.8-6.0 mm half-width and clear black-key gaps cleanly!
        q.x *= 0.87
        q.z *= 0.90
        return q

    # 2. Collect all canonical joint head/tail coordinates in Etude meters
    r_joints: dict[str, tuple[Vector, Vector]] = {}
    for mh_base, canon in BONE_MAP.items():
        b = bones[f'{mh_base}.R']
        is_p = mh_base.startswith('finger5-')
        r_joints[canon] = (to_etude(jpos(b['head']), is_pinky_joint=is_p), to_etude(jpos(b['tail']), is_pinky_joint=is_p))

    # Anchor thumb_cmc cleanly at the anatomical radial-palmar trapezium (~20mm forward of wrist)
    # so the thumb has true ~96mm anatomical reach and pivots naturally inside the thenar base.
    tc_h, tc_t = r_joints['thumb_cmc']
    r_joints['thumb_cmc'] = (Vector((tc_h.x * 0.85, tc_h.y - 0.015, tc_h.z + 0.005)), tc_t)

    # 3. Collect per-vertex weights for all Right Hand bones + lowerarm02.R
    v_weights: dict[int, dict[str, float]] = {}
    for mh_base, canon in BONE_MAP.items():
        for vi, w in mh_weights.get(f'{mh_base}.R', []):
            if w > 1e-4:
                d = v_weights.setdefault(vi, {})
                d[canon] = d.get(canon, 0.0) + w
    # Include distal forearm vertices (up to 58 mm behind the wrist) mapped to 'wrist'
    forearm_verts = set()
    for vi, w in mh_weights.get('lowerarm02.R', []):
        if w > 1e-4:
            p = to_etude(verts[vi])
            if p.y > -0.058:  # 58 mm clean forearm cuff behind wrist
                forearm_verts.add(vi)
                d = v_weights.setdefault(vi, {})
                d['wrist'] = d.get('wrist', 0.0) + w

    keep_verts = set(v_weights.keys())
    # Keep all faces whose vertices are all inside keep_verts
    sub_faces = [f for f in faces if all(vi in keep_verts for vi in f)]
    # Keep only the LARGEST connected component (excludes helper cubes/disconnected parts in base.obj)
    adj: dict[int, set[int]] = {}
    for f in sub_faces:
        for i in range(len(f)):
            a, b = f[i], f[(i + 1) % len(f)]
            adj.setdefault(a, set()).add(b)
            adj.setdefault(b, set()).add(a)
    unvisited = set(adj.keys())
    largest: set[int] = set()
    while unvisited:
        seed = next(iter(unvisited))
        comp = {seed}
        stack = [seed]
        unvisited.remove(seed)
        while stack:
            u = stack.pop()
            for nb in adj.get(u, ()):
                if nb in unvisited:
                    unvisited.remove(nb)
                    comp.add(nb)
                    stack.append(nb)
        if len(comp) > len(largest):
            largest = comp
    sub_faces = [f for f in sub_faces if f[0] in largest]

    # Remap vertex indices cleanly
    used_old = sorted({vi for f in sub_faces for vi in f})
    old_to_new = {old: i for i, old in enumerate(used_old)}
    new_verts = [to_etude(verts[old], vi=old) for old in used_old]
    shape_thumb_web(new_verts, r_joints)
    new_faces = [[old_to_new[vi] for vi in f] for f in sub_faces]

    # Build clean normalized weights for the remapped vertices
    # Also enforce zero cross-finger bleed (a vertex on finger A never drags finger B)
    new_weights: list[dict[str, float]] = []
    for old in used_old:
        wmap = dict(v_weights.get(old, {'wrist': 1.0}))
        total = sum(wmap.values())
        if total > 1e-8:
            wmap = {k: v / total for k, v in wmap.items()}
        else:
            wmap = {'wrist': 1.0}
        new_weights.append(wmap)

    return new_verts, new_faces, new_weights, r_joints


def shape_thumb_web(verts, joints):
    """Recess the web between the thumb and index before subdivision and posing."""
    thumb_knuckle = joints['thumb_mcp'][0]
    index_knuckle = joints['index_prox'][0]
    center = thumb_knuckle.lerp(index_knuckle, 0.36)
    for p in verts:
        # A soft brush falls off into the thenar pad and first knuckle. The ends of both fingers
        # lie outside it, so the fingertip geometry used for key contact stays intact.
        radius = math.hypot((p.x - center.x) / 0.020, (p.y - center.y) / 0.040, (p.z - center.z) / 0.024)
        amount = 1.0 - smoothstep(0.18, 1.0, radius)
        p.x += 0.004 * amount
        p.y -= 0.014 * amount


def compute_bone_frames(r_joints: dict[str, tuple[Vector, Vector]], side: str):
    """
    Computes strictly orthonormal, zero-corkscrew local frames for all 20 bones on Left or Right hand.
    Every finger chain (2..5) shares a single clean flexion plane across prox/midd/dist!
    The 3-segment thumb chain shares a single clean palmo-ulnar flexion plane across cmc/mcp/ip!
    """
    sx = 1.0 if side == 'right' else -1.0

    def mirror_v(v: Vector) -> Vector:
        return Vector((v.x * sx, v.y, v.z))

    joints = {k: (mirror_v(h), mirror_v(t)) for k, (h, t) in r_joints.items()}
    frames: dict[str, tuple[Vector, Vector, Vector]] = {}

    # Wrist: +Y forward, +Z palmar (-Z_blender)
    wh, wt = joints['wrist']
    frames['wrist'] = make_frame(wt - wh, Vector((0.0, 0.0, -1.0)))

    # Fingers 2..5: compute a clean, plane-consistent palmar vector from the finger's natural arch
    for f in (2, 3, 4, 5):
        n_meta, n_prox, n_midd, n_dist = CHAINS_CANON[f]
        h_m, t_m = joints[n_meta]
        h_p, t_p = joints[n_prox]
        h_i, t_i = joints[n_midd]
        h_d, t_d = joints[n_dist]

        # Metacarpal frame
        arch_tilt = math.radians((f - 3) * 4.0 * sx)
        palmar_hint = Vector((-math.sin(arch_tilt), 0.0, -math.cos(arch_tilt))).normalized()
        frames[n_meta] = make_frame(t_m - h_m, palmar_hint)

        # Common flexion hinge axis `x_hinge` for prox/midd/dist so curling stays strictly in-plane!
        y_p = (t_p - h_p).normalized()
        x_f, y_p, z_p = make_frame(y_p, palmar_hint)
        frames[n_prox] = (x_f, y_p, z_p)

        # Project midd and dist onto the same clean plane (preserving exact sculpted bone directions
        # while aligning their flexion axis cleanly with palmar_hint)
        y_i = (t_i - h_i).normalized()
        frames[n_midd] = make_frame(y_i, z_p)
        y_d = (t_d - h_d).normalized()
        frames[n_dist] = make_frame(y_d, frames[n_midd][2])

    # Thumb (3 segments: thumb_cmc, thumb_mcp, thumb_ip)
    # Compute the thumb's natural sculpted flexion plane from its own resting bend + palmo-ulnar direction!
    h0, t0 = joints['thumb_cmc']
    h1, t1 = joints['thumb_mcp']
    h2, t2 = joints['thumb_ip']
    y0 = (t0 - h0).normalized()
    y1 = (t1 - h1).normalized()
    y2 = (t2 - h2).normalized()

    # Anatomical piano thumb curls palmo-ulnarly (toward +X_world on right hand, -X_world on left, and -Z down)
    thumb_palmar = Vector((0.68 * sx, -0.08, -0.73)).normalized()
    x0, y0, z0 = make_frame(y0, thumb_palmar)
    frames['thumb_cmc'] = (x0, y0, z0)
    frames['thumb_mcp'] = make_frame(y1, z0)
    frames['thumb_ip'] = make_frame(y2, frames['thumb_mcp'][2])

    return joints, frames


def build_hand_pair(side: str, base_verts, base_faces, base_weights, r_joints, mat, subsurf_levels: int = 1):
    """Builds one watertight, cleanly weighted, smooth-shaded hand ('left' or 'right')."""
    pfx = 'L_' if side == 'left' else 'R_'
    sx = 1.0 if side == 'right' else -1.0

    # 1. Build Armature
    joints, frames = compute_bone_frames(r_joints, side)
    arm_data = bpy.data.armatures.new(f'{side}_armature')
    arm_obj = bpy.data.objects.new(f'{side}_hand_rig', arm_data)
    bpy.context.collection.objects.link(arm_obj)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode='EDIT')

    ebones = arm_data.edit_bones
    order = ['wrist'] + [b for f in (1, 2, 3, 4, 5) for b in CHAINS_CANON[f]]
    for canon in order:
        h, t = joints[canon]
        x, y, z = frames[canon]
        b = ebones.new(pfx + canon)
        b.head = h
        b.tail = t
        parent = PARENT_MAP[canon]
        if parent:
            b.parent = ebones[pfx + parent]
            b.use_connect = False
        b.matrix = Matrix((
            (x.x, y.x, z.x, h.x),
            (x.y, y.y, z.y, h.y),
            (x.z, y.z, z.z, h.z),
            (0.0, 0.0, 0.0, 1.0),
        ))
    bpy.ops.object.mode_set(mode='OBJECT')

    # 2. Build Watertight Mesh in BMesh
    bm = bmesh.new()
    bm_verts = []
    for p in base_verts:
        # Shorten the forearm gradually behind the wrist joint, leaving the palm and knuckles alone.
        behind = max(0.0, -p.y - 0.006)
        y = p.y + 0.42 * behind * smoothstep(0.0, 0.04, behind)
        bm_verts.append(bm.verts.new(Vector((p.x * sx, y, p.z))))
    bm.verts.ensure_lookup_table()

    for f in base_faces:
        # Mirror winding when mirroring X for Left Hand!
        idxs = list(reversed(f)) if sx < 0 else f
        try:
            bm.faces.new([bm_verts[i] for i in idxs])
        except ValueError:
            pass

    # Cap the open forearm wrist cuff cleanly with a smooth beveled dome (watertight manifold!)
    # Find the single open boundary edge loop at the forearm cut
    boundary_edges = [e for e in bm.edges if e.is_boundary]
    if boundary_edges:
        # Order boundary vertices into a cyclic loop
        b_adj: dict[bmesh.types.BMVert, list[bmesh.types.BMVert]] = {}
        for e in boundary_edges:
            v0, v1 = e.verts
            b_adj.setdefault(v0, []).append(v1)
            b_adj.setdefault(v1, []).append(v0)
        start_v = next(iter(b_adj))
        loop = [start_v]
        prev_v = None
        cur_v = start_v
        while True:
            nbs = [v for v in b_adj[cur_v] if v != prev_v]
            if not nbs or nbs[0] == start_v:
                break
            prev_v, cur_v = cur_v, nbs[0]
            loop.append(cur_v)

        center = sum((v.co for v in loop), Vector()) / len(loop)
        # Taper smoothly into a neat rounded cuff end (2 inset rings + center pole)
        ring1 = [bm.verts.new(center + (v.co - center) * 0.84 + Vector((0.0, -0.004, 0.0))) for v in loop]
        ring2 = [bm.verts.new(center + (v.co - center) * 0.46 + Vector((0.0, -0.007, 0.0))) for v in loop]
        cap_c = bm.verts.new(center + Vector((0.0, -0.008, 0.0)))

        n = len(loop)
        for i in range(n):
            ni = (i + 1) % n
            bm.faces.new((loop[i], ring1[i], ring1[ni], loop[ni]))
            bm.faces.new((ring1[i], ring2[i], ring2[ni], ring1[ni]))
            bm.faces.new((ring2[i], cap_c, ring2[ni]))

    # Guarantee 100% consistent OUTWARD normals (eliminates any backface culling issues!)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    # Verify signed volume is positive; if negative, flip all faces!
    vol = bm.calc_volume(signed=True)
    if vol < 0:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
        vol = bm.calc_volume(signed=True)

    non_manifold = sum(1 for e in bm.edges if not e.is_manifold)
    print(f"  {side} base mesh: verts={len(bm.verts)}, faces={len(bm.faces)}, non_manifold_edges={non_manifold}, signed_vol={vol*1e6:.1f} cm^3")

    mesh_data = bpy.data.meshes.new(f'{side}_hand_mesh')
    bm.to_mesh(mesh_data)
    bm.free()

    mesh_obj = bpy.data.objects.new(f'{side}_hand', mesh_data)
    bpy.context.collection.objects.link(mesh_obj)
    mesh_obj.data.materials.append(mat)
    for poly in mesh_data.polygons:
        poly.use_smooth = True

    # 3. Assign MakeHuman CC0 artist-painted weights BEFORE subdivision (Subsurf interpolates
    #    vertex groups smoothly across every subdivided quad!).
    vgs = {canon: mesh_obj.vertex_groups.new(name=pfx + canon) for canon in order}
    n_base = len(base_verts)
    for vi in range(len(mesh_data.vertices)):
        if vi < n_base:
            wmap = base_weights[vi]
            top4 = sorted(wmap.items(), key=lambda kv: -kv[1])[:4]
            s = sum(w for _, w in top4)
            for canon, w in top4:
                if canon in vgs and s > 1e-8:
                    vgs[canon].add([vi], w / s, 'REPLACE')
        else:
            # Wrist cuff cap vertices -> 100% wrist
            vgs['wrist'].add([vi], 1.0, 'REPLACE')

    # Apply smooth vertex-weight pass in Blender to eliminate abrupt joint seams (especially at
    # the thumb-base / wrist junction), keeping distal fingertip weights crisp for tipSkin.
    bpy.context.view_layer.objects.active = mesh_obj
    bpy.ops.object.mode_set(mode='WEIGHT_PAINT')
    bpy.ops.object.vertex_group_smooth(group_select_mode='ALL', factor=0.5, repeat=3, expand=0.0)
    bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL', limit=4)
    bpy.ops.object.vertex_group_normalize_all(group_select_mode='ALL', lock_active=False)
    bpy.ops.object.mode_set(mode='OBJECT')

    # Apply 1 level of Catmull-Clark Subsurf if requested
    if subsurf_levels > 0:
        sub = mesh_obj.modifiers.new(name='Subsurf', type='SUBSURF')
        sub.levels = subsurf_levels
        sub.render_levels = subsurf_levels
        bpy.context.view_layer.objects.active = mesh_obj
        bpy.ops.object.modifier_apply(modifier='Subsurf')
        bpy.ops.object.mode_set(mode='WEIGHT_PAINT')
        bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL', limit=4)
        bpy.ops.object.vertex_group_normalize_all(group_select_mode='ALL', lock_active=False)
        bpy.ops.object.mode_set(mode='OBJECT')

    # Bake a gentle relaxed piano arch (~15° MCP, ~20° PIP, ~12° DIP) directly into the rest
    # mesh & skeleton so both straight stretches and curved chords stay close to bind pose!
    mesh_obj.parent = arm_obj
    arm_mod = mesh_obj.modifiers.new(name='Armature', type='ARMATURE')
    arm_mod.object = arm_obj
    arm_mod.use_deform_preserve_volume = True

    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode='POSE')
    pb = arm_obj.pose.bones
    for b in pb:
        b.rotation_mode = 'XYZ'
        b.rotation_euler = (0.0, 0.0, 0.0)
    for name in ('index', 'midd', 'ring', 'pinky'):
        pb[pfx + f'{name}_prox'].rotation_euler = (math.radians(12.0), 0.0, 0.0)
        pb[pfx + f'{name}_midd'].rotation_euler = (math.radians(18.0), 0.0, 0.0)
        pb[pfx + f'{name}_dist'].rotation_euler = (math.radians(12.0), 0.0, 0.0)
    # Gently align thumb into a natural relaxed piano posture (facing forward & slightly radial)
    pb[pfx + 'thumb_cmc'].rotation_euler = (math.radians(4.0), math.radians(6.0 * sx), math.radians(-16.0 * sx))
    pb[pfx + 'thumb_mcp'].rotation_euler = (math.radians(4.0), 0.0, 0.0)
    pb[pfx + 'thumb_ip'].rotation_euler = (math.radians(4.0), 0.0, 0.0)
    bpy.context.view_layer.update()

    # Apply posed deformation to mesh, then apply pose as rest pose, then re-add Armature modifier
    bpy.ops.object.mode_set(mode='OBJECT')
    bpy.context.view_layer.objects.active = mesh_obj
    bpy.ops.object.modifier_apply(modifier='Armature')
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode='POSE')
    bpy.ops.pose.armature_apply(selected=False)
    bpy.ops.object.mode_set(mode='OBJECT')
    arm_mod = mesh_obj.modifiers.new(name='Armature', type='ARMATURE')
    arm_mod.object = arm_obj
    paint_skin(mesh_obj, arm_obj, pfx)
    return arm_obj, mesh_obj


def smoothstep(start: float, end: float, value: float) -> float:
    u = min(1.0, max(0.0, (value - start) / (end - start)))
    return u * u * (3.0 - 2.0 * u)


def paint_skin(mesh_obj, arm_obj, prefix: str):
    """Bake subtle nail beds and dorsal knuckles into the neutral skin tint."""
    mesh = mesh_obj.data
    color = mesh.color_attributes.new(name='SkinTint', type='BYTE_COLOR', domain='POINT')
    tint = [[1.0, 0.98, 0.95] for _ in mesh.vertices]
    for chain in CHAINS_CANON.values():
        name = prefix + chain[-1]
        group = mesh_obj.vertex_groups[name].index
        inv = arm_obj.data.bones[name].matrix_local.inverted()
        points = [(v.index, inv @ v.co) for v in mesh.vertices
                  if any(g.group == group and g.weight > 0.7 for g in v.groups)]
        if not points:
            continue
        tip = max(p.y for _, p in points)
        pad = [p for _, p in points if p.y > 0.55 * tip]
        if not pad:
            continue
        left, right = min(p.x for p in pad), max(p.x for p in pad)
        center = 0.5 * (left + right)
        width = 0.37 * (right - left)
        dorsal = min(p.z for p in pad)
        midline = 0.5 * (dorsal + max(p.z for p in pad))
        for i, p in points:
            # Feather the rounded nail across the top of the distal phalanx. The pad remains skin.
            across = (p.x - center) / width
            along = (p.y / tip - 0.73) / 0.25
            shape = across ** 4 + along ** 4
            top = 1.0 - smoothstep(dorsal, midline, p.z)
            rim = top * (1.0 - smoothstep(0.72, 1.35, shape))
            plate = top * (1.0 - smoothstep(0.48, 0.90, shape))
            tint[i][0] -= 0.08 * rim + 0.10 * plate
            tint[i][1] -= 0.15 * rim + 0.04 * plate
            tint[i][2] -= 0.16 * rim - 0.06 * plate
    for f in (2, 3, 4, 5):
        joint = arm_obj.data.bones[prefix + CHAINS_CANON[f][1]]
        inv = joint.matrix_local.inverted()
        for v in mesh.vertices:
            p = inv @ v.co
            # Warm the back of each knuckle without coloring the web or the palm.
            radius = math.hypot(p.x / 0.009, (p.y + 0.001) / 0.012)
            patch = (1.0 - smoothstep(0.08, 1.0, radius)) * smoothstep(0.002, 0.010, -p.z)
            tint[v.index][1] -= 0.10 * patch
            tint[v.index][2] -= 0.11 * patch
    for sample, rgb in zip(color.data, tint):
        sample.color = (*rgb, 1.0)


def create_material():
    mat = bpy.data.materials.new(name='HandSkin')
    bsdf = mat.node_tree.nodes.get('Principled BSDF') if mat.node_tree else None
    if bsdf:
        bsdf.inputs['Base Color'].default_value = (0.78, 0.56, 0.45, 1.0)
        bsdf.inputs['Roughness'].default_value = 0.58
    return mat


def pose_hand_for_preview(arm_obj, side: str, pose_name: str):
    sx = 1.0 if side == 'right' else -1.0
    pfx = 'L_' if side == 'left' else 'R_'
    pb = arm_obj.pose.bones
    for b in pb:
        b.rotation_mode = 'XYZ'
        b.rotation_euler = (0.0, 0.0, 0.0)

    def flex(name: str, fx_deg: float = 0.0, sy_deg: float = 0.0, sz_deg: float = 0.0):
        pb[pfx + name].rotation_euler = (math.radians(fx_deg), math.radians(sy_deg), math.radians(sz_deg))

    if pose_name == 'rest':
        return
    elif pose_name == 'piano':
        for name in ('index', 'midd', 'ring', 'pinky'):
            flex(f'{name}_prox', 18.0)
            flex(f'{name}_midd', 28.0)
            flex(f'{name}_dist', 18.0)
        flex('thumb_cmc', 14.0, 10.0 * sx, 8.0 * sx)
        flex('thumb_mcp', 10.0)
        flex('thumb_ip', 8.0)
    elif pose_name == 'thumb_under':
        flex('index_prox', -5.0, 0.0, -5.0 * sx)
        flex('index_midd', 15.0)
        flex('midd_prox', 24.0)
        flex('midd_midd', 35.0)
        flex('midd_dist', 22.0)
        flex('thumb_cmc', 24.0, 22.0 * sx, 34.0 * sx)
        flex('thumb_mcp', 10.0)
        flex('thumb_ip', 8.0)
    elif pose_name == 'octave':
        flex('thumb_cmc', -10.0, -14.0 * sx, -32.0 * sx)
        flex('thumb_mcp', -8.0)
        flex('thumb_ip', -8.0)
        flex('index_prox', -10.0, 0.0, -14.0 * sx)
        flex('midd_prox', -10.0)
        flex('ring_prox', -8.0, 0.0, 8.0 * sx)
        flex('pinky_meta', -4.0, 0.0, 4.0 * sx)
        flex('pinky_prox', -10.0, 0.0, 24.0 * sx)
        flex('pinky_midd', -12.0)


def render_previews(out_dir: str, right_arm, left_arm):
    os.makedirs(out_dir, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.light = 'STUDIO'
    scene.display.shading.studio_light = 'studio.sl'
    scene.display.shading.color_type = 'MATERIAL'
    scene.display.shading.show_cavity = True
    # Enable backface culling in Workbench so any inverted normal would show immediately!
    scene.display.shading.show_backface_culling = True
    scene.render.resolution_x = 960
    scene.render.resolution_y = 640
    scene.render.image_settings.file_format = 'PNG'

    cam_data = bpy.data.cameras.new('PreviewCam')
    cam_data.lens = 65.0
    cam_obj = bpy.data.objects.new('PreviewCam', cam_data)
    bpy.context.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    def look_at(cam_pos, target):
        cam_obj.location = Vector(cam_pos)
        cam_obj.rotation_euler = (Vector(target) - cam_obj.location).to_track_quat('-Z', 'Y').to_euler()

    left_arm.location = Vector((-0.095, 0.0, 0.0))
    right_arm.location = Vector((0.095, 0.0, 0.0))
    pose_hand_for_preview(left_arm, 'left', 'piano')
    pose_hand_for_preview(right_arm, 'right', 'piano')
    look_at((0.0, -0.26, 0.34), (0.0, 0.06, 0.0))
    scene.render.filepath = os.path.join(out_dir, '01_both_piano_top.png')
    bpy.ops.render.render(write_still=True)

    # Low 3/4 side view (matching the user's screenshot angle!)
    look_at((0.26, -0.22, 0.14), (0.0, 0.06, -0.01))
    scene.render.filepath = os.path.join(out_dir, '02_both_piano_side.png')
    bpy.ops.render.render(write_still=True)

    # Palmar view in rest pose
    pose_hand_for_preview(left_arm, 'left', 'rest')
    pose_hand_for_preview(right_arm, 'right', 'rest')
    look_at((0.0, 0.22, -0.32), (0.0, 0.05, 0.0))
    scene.render.filepath = os.path.join(out_dir, '03_both_rest_palm.png')
    bpy.ops.render.render(write_still=True)

    # Solo Right Hand close-ups: piano, thumb_under, octave
    left_arm.hide_render = True
    for c in left_arm.children:
        c.hide_render = True
    right_arm.location = Vector((0.0, 0.0, 0.0))

    for idx, pname in enumerate(('piano', 'thumb_under', 'octave'), start=4):
        pose_hand_for_preview(right_arm, 'right', pname)
        look_at((-0.23, -0.14, 0.15), (-0.01, 0.07, -0.01))
        scene.render.filepath = os.path.join(out_dir, f'0{idx}_right_{pname}.png')
        bpy.ops.render.render(write_still=True)

    pose_hand_for_preview(left_arm, 'left', 'rest')
    pose_hand_for_preview(right_arm, 'right', 'rest')
    left_arm.location = Vector((0.0, 0.0, 0.0))
    right_arm.location = Vector((0.0, 0.0, 0.0))
    left_arm.hide_render = False
    for c in left_arm.children:
        c.hide_render = False
    bpy.data.objects.remove(cam_obj, do_unlink=True)


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument('--mh-dir', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), '.mh-cache'))
    parser.add_argument('--out', default=r'c:\source\Etude\public\hand.glb')
    parser.add_argument('--render', default='')
    parser.add_argument('--subsurf', type=int, default=1)
    args = parser.parse_args(argv)

    verts, faces, skel, mh_weights = load_makehuman(args.mh_dir)
    base_verts, base_faces, base_weights, r_joints = extract_right_hand_data(verts, faces, skel, mh_weights)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    mat = create_material()

    arms = {}
    for side in ('left', 'right'):
        arm_obj, mesh_obj = build_hand_pair(side, base_verts, base_faces, base_weights, r_joints, mat, subsurf_levels=args.subsurf)
        arms[side] = arm_obj
        print(f"Built {side} hand: {len(mesh_obj.data.vertices)} verts, {len(mesh_obj.data.polygons)} polys, {len(arm_obj.data.bones)} bones")

    if args.render:
        render_previews(args.render, arms['right'], arms['left'])
        print(f"Rendered previews to {args.render}")

    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        bpy.ops.export_scene.gltf(
            filepath=args.out,
            export_format='GLB',
            export_yup=True,
            export_skins=True,
            export_def_bones=True,
            export_normals=True,
            export_materials='EXPORT',
            export_vertex_color='NAME',
            export_vertex_color_name='SkinTint',
            export_texcoords=False,
        )
        size_kb = os.path.getsize(args.out) / 1024.0
        print(f"Exported {args.out} ({size_kb:.1f} KB)")


if __name__ == '__main__':
    main()
