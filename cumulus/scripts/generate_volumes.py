"""Generate deterministic, tileable 3-D noise and a cumulus signed-distance field.
Run once: python scripts/generate_volumes.py (requires NumPy and SciPy).
The browser uses the binary textures directly. No images or cloud billboards.
"""
from pathlib import Path
import numpy as np
import sys

ROOT = Path(__file__).resolve().parents[1] / 'public' / 'volumes'
ROOT.mkdir(parents=True, exist_ok=True)
N = 128
rng = np.random.default_rng(2147)

def value_noise(cells):
    grid = rng.random((cells, cells, cells), dtype=np.float32)
    # Explicit periodic interpolation, with the quintic fade used by Perlin noise.
    a = np.arange(N, dtype=np.float32) * cells / N
    i = np.floor(a).astype(int)
    f = a - i
    f = f*f*f*(f*(f*6-15)+10)
    out = np.zeros((N,N,N), dtype=np.float32)
    for z in (0,1):
        for y in (0,1):
            for x in (0,1):
                corner = grid[(i[:,None,None]+z)%cells,
                              (i[None,:,None]+y)%cells,
                              (i[None,None,:]+x)%cells]
                weight = (f if z else 1-f)[:,None,None] * (f if y else 1-f)[None,:,None] * (f if x else 1-f)[None,None,:]
                out += corner*weight
    return out

def worley(cells):
    print('Worley', cells, flush=True)
    points = rng.random((cells,cells,cells,3), dtype=np.float32)
    a = np.arange(N,dtype=np.float32)*cells/N
    i = np.floor(a).astype(int)
    f = a-i
    nearest = np.full((N,N,N), 10, dtype=np.float32)
    for dz in (-1,0,1):
        for dy in (-1,0,1):
            for dx in (-1,0,1):
                p = points[(i[:,None,None]+dz)%cells,
                           (i[None,:,None]+dy)%cells,
                           (i[None,None,:]+dx)%cells]
                dist = (p[...,0]+dx-f[None,None,:])**2
                dist += (p[...,1]+dy-f[None,:,None])**2
                dist += (p[...,2]+dz-f[:,None,None])**2
                np.minimum(nearest, dist, out=nearest)
    return np.clip(1-np.sqrt(nearest)/1.18, 0, 1)

if '--shape-only' not in sys.argv:
    print('Generating periodic fractal noise...', flush=True)
    perlin = sum(value_noise(c)*w for c,w in [(4,.55),(8,.26),(16,.13),(32,.06)])
    # Extend the useful dynamic range without clipping fine-scale details.
    perlin = np.clip((perlin-.22)/.56,0,1)
    w8,w16,w32 = worley(8),worley(16),worley(32)
    base = perlin*.65 + w8*.25 + w16*.1
    noise = np.stack([base,w8,w16,w32], axis=-1)
    (np.clip(noise,0,1)*255).astype(np.uint8).tofile(ROOT/'noise-128.bin')
    print('Noise range', [(float(noise[...,c].min()),float(noise[...,c].max()),float(noise[...,c].mean())) for c in range(4)], flush=True)
    

# Photo-reference morphology: a connected updraft with unequal cauliflower
# towers, not an ellipsoidal cotton ball covered in uniform fuzz. Two distinct
# three-dimensional distance fields share one compact RG texture: a towering
# congestus and a lower, broader cloud bank. Both remain full 3-D media.
x = np.linspace(-5.6,5.6,N,dtype=np.float32)[None,None,:]
y = np.linspace(-.8,6.0,N,dtype=np.float32)[None,:,None]
z = np.linspace(-4.2,4.2,N,dtype=np.float32)[:,None,None]

tower = [
 (-2.08,1.02,-.05,1.12,.96,1.10),(-.85,1.20,-.15,1.50,1.19,1.25),
 (.64,1.08,-.12,1.40,1.07,1.19),(1.98,.98,.08,1.10,.95,1.03),
 (-.33,2.18,-.08,1.55,1.42,1.32),(-.32,3.26,-.11,1.38,1.20,1.19),
 (-.39,4.12,-.16,1.38,1.25,1.19),
 (-1.77,1.85,-.21,1.07,1.05,.96),(-1.58,2.70,-.24,.93,.89,.88),
 (-1.29,3.37,-.25,.80,.77,.78),(1.31,1.93,-.34,1.16,1.12,1.04),
 (1.18,2.85,-.31,.98,.95,.91),(.92,3.54,-.28,.85,.81,.80),
 (-.53,2.56,-1.14,.93,1.03,.85),(.51,3.30,-.91,.82,.91,.78),
 (-1.18,1.38,1.03,.88,.86,.78),(.24,1.63,1.08,.90,.93,.79),
 (-.88,2.53,1.00,.78,.81,.72),(-.28,3.39,.89,.77,.77,.68),
]
bank = [
 (-3.00,.83,-.1,.94,.72,.94),(-1.75,1.02,-.18,1.25,.98,1.10),
 (-.28,1.03,-.12,1.44,1.04,1.20),(1.23,.93,.04,1.28,.90,1.07),
 (2.78,.79,-.08,.97,.73,.89),(-1.60,1.82,-.30,.88,.83,.85),
 (-.57,2.02,-.25,.84,.92,.82),(.64,1.82,-.25,.91,.86,.83),
 (1.61,1.52,.11,.71,.72,.73),(-1.20,1.12,.93,.88,.87,.78),
 (.25,1.18,1.01,1.03,.92,.86),(1.66,.94,.85,.72,.70,.66),
]

def make_shape(lobes,seed,secondary):
    field=np.full((N,N,N),-100,dtype=np.float32)
    rng_shape=np.random.default_rng(seed)
    def add(center,radii,k):
        nonlocal field
        sx,sy,sz=center;rx,ry,rz=radii
        # A conservative, positive-inside ellipsoidal distance approximation.
        d=(1-np.sqrt(((x-sx)/rx)**2+((y-sy)/ry)**2+((z-sz)/rz)**2))*min(rx,ry,rz)
        h=np.clip(.5+.5*(field-d)/k,0,1)
        field=d*(1-h)+field*h+k*h*(1-h)
    for sx,sy,sz,rx,ry,rz in lobes:
        add((sx,sy,sz),(rx,ry,rz),.14)
    for sx,sy,sz,rx,ry,rz in lobes:
        r=min(rx,ry,rz)
        for j in range(secondary):
            ny=-.28+1.23*(j+.5)/secondary+rng_shape.uniform(-.035,.035)
            phi=j*2.399963+rng_shape.uniform(-.5,.5)
            horizontal=np.sqrt(1-ny*ny)
            normal=np.array([horizontal*np.cos(phi),ny,horizontal*np.sin(phi)])
            radius=r*rng_shape.uniform(.30,.47)
            center=np.array([sx,sy,sz])+normal*np.array([rx,ry,rz])*rng_shape.uniform(.91,1.0)
            radii=radius*rng_shape.uniform([.91,.94,.91],[1.09,1.10,1.08])
            add(center,radii,.048)
            # Fine boiling detail belongs to the leading caps, not to a
            # disconnected noisy halo around the entire cloud silhouette.
            if 1.8<sy<3.9:
                for q in range(2):
                    ny2=rng_shape.uniform(-.05,.65)
                    phi2=rng_shape.uniform(0,2*np.pi)
                    horizontal2=np.sqrt(1-ny2*ny2)
                    n2=np.array([horizontal2*np.cos(phi2),ny2,horizontal2*np.sin(phi2)])
                    rr=radius*rng_shape.uniform(.31,.43)
                    center2=center+n2*radii*.90
                    add(center2,(rr,rr*1.06,rr),.022)
    # A common lifting-condensation level creates a flatter, dark underside.
    field=np.minimum(field,(y-.19)*1.65)
    return np.clip((field+2)/5,0,1)

print('Building photo-referenced towering congestus and lower bank...',flush=True)
shape=np.stack([make_shape(tower,18271,12),make_shape(bank,91428,8)],axis=-1)
(shape*255).astype(np.uint8).tofile(ROOT/'shape-128.bin')
print('Saved', ROOT, flush=True)

# Compact, low-pass-filtered volumes for phones (87.5% less texture data).
for name,channels in [('noise',4),('shape',2)]:
    a=np.fromfile(ROOT/f'{name}-128.bin',dtype=np.uint8).reshape(64,2,64,2,64,2,channels)
    np.rint(a.mean(axis=(1,3,5))).astype(np.uint8).tofile(ROOT/f'{name}-64.bin')
print('Saved compact 64³ mobile volumes.', flush=True)

# 96³ keeps three samples across the finest Worley cells: sharper than the
# battery profile, still less than half of the original 128³ texture memory.
from scipy.ndimage import zoom
for name,channels in [('noise',4),('shape',2)]:
    a=np.fromfile(ROOT/f'{name}-128.bin',dtype=np.uint8).reshape(128,128,128,channels)
    b=zoom(a,(.75,.75,.75,1),order=1,mode='grid-wrap',grid_mode=True)
    b.astype(np.uint8).tofile(ROOT/f'{name}-96.bin')
print('Saved 96³ photographic mobile volumes.', flush=True)
