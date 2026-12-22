'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useThree, useFrame } from '@react-three/fiber';
import { ContactShadows, Bounds, Environment, Lightformer } from '@react-three/drei';
import { useCoarsePointer } from '@/hooks/useCoarsePointer';
import Tshirt3DModel, { ShirtDesign, ShirtVariant, preloadFamily } from './Tshirt3DModel';
import { angleForArea } from './placements';
import { DesignTransform } from './decalTransform';
import type { DecalPreviewFn } from './DecalDragController';

// Camera position sets the viewing angle; Bounds auto-fits the distance.
const CAMERA = { position: [0, 0, 3.2] as [number, number, number], fov: 30 };

/** The framing each garment gets on a canvas TALLER than 3:4 — i.e. the phone
 *  full-screen share stage — relative to the 3:4 card framing. Above 1 the
 *  garment is drawn larger than in a card; BELOW 1 it is deliberately drawn
 *  smaller, because a card sits inside a padded page while this stage runs edge
 *  to edge against the bezel, and several garments fill 95-99% of a card's width
 *  once they spin.
 *
 *  Every entry is the zoom at which the silhouette still clears all four canvas
 *  edges by 6% of the canvas width AT ITS WORST ROTATION — measured off the
 *  rendered canvas alpha over a full 360° turntable sweep at 15° steps, on
 *  360×640 / 390×844 / 430×932, with the worst angle of the worst viewport
 *  deciding, then rounded DOWN to 1/100. A variant missing from the map keeps
 *  the card framing (1).
 *
 *  Trailing % = the width the silhouette covered at its worst rotation BEFORE
 *  this table was re-derived — that is what left (or denied) the room. */
const MAX_ZOOM: Record<string, number> = {
  tshirt: 1.08,      // was 1.15 → 93.3%
  polo: 1.17,        // was 1.25 → 87.2%
  oversized: 0.91,   // was 1    → 95.4%
  sweatshirt: 0.9,   // was 1    → 97.8%
  hoodie: 0.88,      // was 1    → 95.4%
  ziphoodie: 0.88,   // was 1    → 95.4%
  cap: 1.09,         // was 1.17 → 93.9% (of a 1.2-margin frame)
  meshcap: 0.9,      // was 1    → 96.7% — side-on the visor fills the frame
  tote: 1.62,        // was 1.7  → 87.9%
  totevolume: 1.56,  // was 1.65 → 91.4%
  dsbag: 0.88,       // was 1    → 97.2%
  buff: 0.81,        // was 1    → 88.9% AND cut off. An oval tube: its worst
                     //   turn is a THIRD-ANGLE view that also swings well
                     //   off-centre, so it reaches the edge long before the
                     //   silhouette looks wide. Re-derived from a frame where
                     //   it still clears the edge — at 1 it is clipped, and a
                     //   clipped silhouette measures 0 however far it overruns.
  apron: 2.4,        // unchanged — never reached: at 0.45, the tallest phone
                     //   aspect there is, the aspect term itself stops at 1.67
  baby: 1.14,        // was 1.22 → 89.1%
  vest: 1.28,        // was 1.38 → 89.5%
};

/**
 * `Bounds` fits by the limiting dimension, and on a PORTRAIT canvas that is
 * always the width: its distance comes out as `margin × maxSize / aspect`, so
 * the visible world width is `margin × maxSize` however tall the canvas is.
 * A full-screen phone stage (~1:2.16) therefore draws the garment at exactly
 * the pixel size it has in a 3:4 card and pads the extra height with backdrop —
 * a cap ends up 183 px tall inside 844 px.
 *
 * This gives that height back: shrink the margin in proportion to how much
 * taller than 3:4 the canvas is, but never past the per-garment ceiling above,
 * which is where a spin would come within 6% of the width of an edge.
 *
 * The "is this canvas taller than 3:4" test is what keeps every card, the cart,
 * the sketch tool and desktop byte-identical: a canvas at 3:4 or wider pins the
 * zoom at 1 and never reads MAX_ZOOM at all, so the entries below 1 — which pull
 * a garment IN from a card framing that is too tight to sit against a phone
 * bezel — reach the full-screen phone stage and nothing else.
 */
function FitBounds({ variant, margin, refitKey, children }: {
  variant?: ShirtVariant;
  margin: number;
  refitKey: string;
  children: React.ReactNode;
}) {
  const aspect = useThree((s) => s.size.width / s.size.height);
  const tall = 0.75 / aspect;
  // The 1% deadband is load-bearing, not cosmetic: `aspect-[3/4]` resolves to a
  // FRACTIONAL height, so a card measures 0.74999 as readily as 0.75. A bare
  // `> 1` would drop it into the phone branch, and now that MAX_ZOOM holds
  // entries below 1 that is a visible jump — a hoodie card would shrink 12% on
  // a sub-pixel. No phone comes near: the tallest aspect in circulation (0.45)
  // puts `tall` at 1.67.
  const zoom = tall > 1.01 ? Math.min(tall, MAX_ZOOM[variant ?? 'tshirt'] ?? 1) : 1;
  return (
    <Bounds key={refitKey} fit clip margin={margin / zoom}>
      {children}
    </Bounds>
  );
}

interface Preview3DStageProps {
  colorHex: string;
  designs: ShirtDesign[];
  showGuides?: boolean;
  activeArea?: string;
  variant?: ShirtVariant;
  modelUrl?: string;
  /** Warm ALL models into cache (designer pages, where types switch).
   *  Leave off on public share pages — they need only their one model. */
  warmAll?: boolean;
  /** Suppress the one-time "drag to rotate" hint overlay (admin sketch tool). */
  noHint?: boolean;
  /** The area being adjusted in the sketch tool: faces the camera and — on a
   *  fine pointer only — locks the turntable and turns drags into design moves
   *  instead of rotation. */
  editArea?: string;
  /** Face THIS turntable angle instead of deriving one from an area — the admin
   *  order viewer (TICKET-006), whose buttons hold angles, not areas. A merely
   *  COTERMINAL value still counts as a change, so re-pressing the selected
   *  angle button turns the garment back after a manual spin. */
  focusAngle?: number;
  onCommit?: (area: string, t: DesignTransform) => void;
  /** Filled with the edited area's live-preview driver, so controls outside the
   *  canvas (the size slider) can preview without a 248 ms reprojection per step. */
  previewRef?: React.MutableRefObject<DecalPreviewFn | null>;
  /** «שחור אמיתי» (TICKET-050). בוליאני מפורש בכוונה, לא spread מותנה: הדגל
   *  לעולם אינו הנשא היחיד — מי שמדליק אותו מעביר גם colorHex='#000000'. */
  trueBlack?: boolean;
}

/** Face `focusArea` the SHORT way around from `cur`. Shared by the focus effect
 *  and the edit-mode snap so the two can never drift apart. */
function shortWayTo(angle: number, cur: number): number {
  const twoPi = Math.PI * 2;
  return cur + (((((angle - cur + Math.PI) % twoPi) + twoPi) % twoPi) - Math.PI);
}

/**
 * Turntable: rotates the shirt around its vertical axis from HORIZONTAL drags
 * only. The canvas keeps `touch-action: pan-y`, so a VERTICAL swipe scrolls the
 * page normally instead of getting trapped by the 3D view (the old OrbitControls
 * blocked page scroll on mobile). Camera stays fixed — only the shirt spins.
 * While `locked` (sketch edit mode ON A FINE POINTER) it neither rotates nor
 * releases the vertical swipe — the drag belongs to the design being adjusted.
 */
function Turntable({
  focusArea,
  focusAngle,
  variant,
  locked,
  onFirstInteract,
  children,
}: {
  focusArea?: string;
  /** An angle handed in directly — wins over `focusArea` when present. */
  focusAngle?: number;
  /** Needed to read the focused area's projector rotation — a shoulder faces
   *  sideways, so the angle is no longer "back or front". */
  variant?: ShirtVariant;
  /** Edit mode with the canvas drag actually enabled: drags belong to the
   *  design, not to the turntable. NEVER just "an area is being edited" — on a
   *  touch pointer nothing takes the drag over, so locking rotation and taking
   *  `touch-action` would trap the finger for nothing. */
  locked?: boolean;
  onFirstInteract?: () => void;
  children: React.ReactNode;
}) {
  const group = useRef<THREE.Group>(null);
  const target = useRef(0);
  const { gl } = useThree();

  // The pointer effect depends on [gl] alone, so reading `locked` inside its
  // handlers would capture the first render's value forever. A ref updated by
  // its own effect is the only way the lock ever takes hold — and `locked` must
  // NOT join the pointer effect's deps, or every toggle re-runs it.
  const lockedRef = useRef(false);
  useEffect(() => {
    lockedRef.current = !!locked;
  }, [locked]);

  // Clicking a design area spins the shirt to face it: back = 180°, a shoulder
  // = ±90°, everything else (and no area / non-design steps) = front. Rotate the
  // SHORT way around from wherever it currently is.
  useEffect(() => {
    target.current = shortWayTo(focusAngle ?? angleForArea(variant, focusArea), target.current);
  }, [focusAngle, focusArea, variant]);

  // Entering edit mode SNAPS to the area's angle instead of lerping there: the
  // px→units mapping assumes the model faces the area square-on (0, π or ±π/2 —
  // the same angle the focus effect above lerps to). Driven by `locked`, not by
  // `focusArea` — re-entering edit on the same area leaves `focusArea` unchanged
  // while the user may have spun the model. Both values must be set: useFrame
  // lerps `rotation.y` back toward `target.current` on the next frame.
  useEffect(() => {
    if (!locked) return;
    target.current = shortWayTo(angleForArea(variant, focusArea), target.current);
    const g = group.current;
    if (g) g.rotation.y = target.current;
  }, [locked, focusArea, variant]);

  // Own effect, so toggling the lock never re-runs the pointer effect.
  // `pan-y` is the right default for a stage sitting INSIDE a scrolling page.
  // A host whose stage is the whole screen has nothing to scroll and overrides
  // this with an `!important` rule (globals.css, `.share-stage-fullbleed
  // canvas`) — an author !important beats an inline style, so that host wins
  // deterministically without this component knowing about it.
  useEffect(() => {
    gl.domElement.style.touchAction = locked ? 'none' : 'pan-y';
  }, [gl, locked]);

  useEffect(() => {
    const el = gl.domElement;
    el.style.cursor = 'grab';
    let dragging = false;
    let lastX = 0;
    const down = (e: PointerEvent) => {
      // Gate `down` too, not just `move`: otherwise the cursor still flips to
      // `grabbing` in edit mode.
      if (lockedRef.current) return;
      dragging = true;
      lastX = e.clientX;
      el.style.cursor = 'grabbing';
      onFirstInteract?.();
    };
    const move = (e: PointerEvent) => {
      if (lockedRef.current || !dragging) return;
      const dx = e.clientX - lastX;
      lastX = e.clientX;
      target.current += dx * 0.01;
    };
    const up = () => {
      dragging = false;
      el.style.cursor = 'grab';
    };
    el.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    return () => {
      el.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
  }, [gl]);

  useFrame(() => {
    const g = group.current;
    if (g) g.rotation.y += (target.current - g.rotation.y) * 0.15;
  });

  return <group ref={group}>{children}</group>;
}

/**
 * Reusable 3D shirt stage: transparent Canvas + procedural studio lighting,
 * turntable rotation, and the shirt model, over the branded background.
 */
export default function Preview3DStage({ colorHex, designs, showGuides, activeArea, variant, modelUrl, warmAll, noHint, editArea, focusAngle, onCommit, previewRef, trueBlack = false }: Preview3DStageProps) {
  const [interacted, setInteracted] = useState(false);
  // Every edit-mode side effect exists to serve the canvas drag, and the drag is
  // off on a touch pointer (`DecalDragController` never attaches). So they are
  // all keyed off THIS, not off `editArea`: on a phone the turntable keeps
  // spinning and the canvas keeps `touch-action: pan-y` for page scroll.
  const coarse = useCoarsePointer();
  const dragEnabled = !!editArea && !coarse;
  useEffect(() => {
    if (!warmAll) return;
    // Delay warming the OTHER cuts of this product (TICKET-037: only its own
    // family — the page cannot switch to another product anyway) so this page's
    // own model wins the bandwidth and appears immediately (even before a
    // colour is chosen).
    const t = setTimeout(() => preloadFamily(variant), 4000);
    return () => clearTimeout(t);
  }, [warmAll, variant]);
  // Re-arm the drag hint every time the user reaches the design step.
  useEffect(() => {
    if (showGuides) setInteracted(false);
  }, [showGuides]);
  // …and auto-dismiss it after 3s even without a drag (same path as the drag).
  useEffect(() => {
    if (!showGuides || interacted) return;
    const t = setTimeout(() => setInteracted(true), 3000);
    return () => clearTimeout(t);
  }, [showGuides, interacted]);
  // The bucket hat's wide brim fills the frame — give it more margin so it
  // reads a touch smaller than the shirts.
  const fitMargin = variant === 'cap' ? 1.2 : 1.0;
  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        background: 'url(/assets/designer-3d-bg.png?v=3) center / cover no-repeat',
      }}
    >
      <Canvas
        shadows
        dpr={[1, 2]}
        camera={{ position: CAMERA.position, fov: CAMERA.fov }}
        gl={{ preserveDrawingBuffer: true, antialias: true, alpha: true }}
        // Size from layout (offsetWidth/Height), not the transformed rect: the
        // docked box animates scale() while the canvas resizes (TICKET-012).
        resize={{ offsetSize: true }}
      >
        <ambientLight intensity={0.22} />
        <directionalLight position={[4, 6, 5]} intensity={1.45} castShadow shadow-mapSize-width={1024} shadow-mapSize-height={1024} />
        {/* Rim light from behind — separates a white shirt from the light bg
            and lets a black shirt's edges/folds catch light. */}
        <directionalLight position={[-3, 4, -5]} intensity={0.8} />
        <Suspense fallback={null}>
          {/* Procedural studio environment (no external HDRI → CSP-safe). */}
          <Environment resolution={256}>
            <Lightformer intensity={2.6} rotation-x={Math.PI / 2} position={[0, 5, -2]} scale={[10, 5, 1]} />
            <Lightformer intensity={1.9} position={[-4, 1, 4]} scale={[3, 5, 1]} />
            <Lightformer intensity={1.9} position={[4, 1, 4]} scale={[3, 5, 1]} />
            <Lightformer intensity={1.0} position={[0, -3, 3]} scale={[8, 3, 1]} color="#ffffff" />
          </Environment>
          {/* key on the model → Bounds remounts and re-fits the framing when
              the shirt swaps (the polo is ~100× larger in world units). No
              `observe`: it must NOT re-fit on container resize between steps —
              the camera distance stays constant across all steps. */}
          <FitBounds refitKey={modelUrl ?? 'tshirt'} variant={variant} margin={fitMargin}>
            <Turntable focusArea={editArea ?? activeArea} focusAngle={focusAngle} variant={variant} locked={dragEnabled} onFirstInteract={() => setInteracted(true)}>
              <Tshirt3DModel
                color={colorHex}
                trueBlack={trueBlack}
                designs={designs}
                showGuides={showGuides}
                activeArea={activeArea}
                editArea={editArea}
                onCommit={onCommit}
                previewRef={previewRef}
                variant={variant}
                modelUrl={modelUrl}
              />
            </Turntable>
          </FitBounds>
          <ContactShadows position={[0, -1.05, 0]} opacity={0.45} scale={6} blur={2.6} far={2} />
        </Suspense>
      </Canvas>

      {/* 360° badge — centered on the branded background, top of the stage.
          The offset is a CSS custom property so a HOST can give it breathing
          room without a prop every call site would have to pass; the fallback
          is the value every stage has always used. See `.share-stage-fullbleed`
          in globals.css — the only place that overrides it today. */}
      <div
        aria-hidden="true"
        data-stage-badge=""
        style={{
          position: 'absolute',
          top: 'var(--stage-badge-top, 4px)',
          left: 0,
          right: 0,
          display: 'flex',
          justifyContent: 'center',
          pointerEvents: 'none',
          zIndex: 2,
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/assets/icon-360.png" alt="" width={64} height={64} style={{ display: 'block' }} />
      </div>

      {/* "It's 3D — drag to rotate" hint centered over the WHOLE shirt area.
          pointerEvents:none so the drag reaches the canvas; fades on 1st touch. */}
      <style>{`@keyframes t3dDrag{0%,100%{transform:translateX(-11px)}50%{transform:translateX(11px)}}`}</style>
      <div
        data-stage-hint=""
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          pointerEvents: 'none',
          zIndex: 3,
          // Only on the design/upload step (showGuides), and until the first drag.
          opacity: showGuides && !interacted && !noHint ? 1 : 0,
          transition: 'opacity 0.6s ease',
          background: 'rgba(12,12,16,0.42)',
          backdropFilter: 'blur(2px)',
          WebkitBackdropFilter: 'blur(2px)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            background: 'rgba(20,20,20,0.72)',
            color: '#ffffff',
            padding: '16px 26px',
            borderRadius: 18,
            boxShadow: '0 4px 22px rgba(0,0,0,0.35)',
            fontFamily: '"Assistant","Rubik",system-ui,sans-serif',
          }}
        >
          <svg
            width="36"
            height="36"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#FFC32E"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{ animation: 't3dDrag 1.6s ease-in-out infinite' }}
          >
            <path d="M8 7 L4 12 L8 17" />
            <path d="M16 7 L20 12 L16 17" />
            <path d="M4 12 H20" />
          </svg>
          <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.25, textAlign: 'right' }}>
            <span style={{ fontSize: 16, fontWeight: 800 }}>גררו לסיבוב</span>
            <span style={{ fontSize: 12, fontWeight: 600, opacity: 0.85 }}>תצוגת 360°</span>
          </div>
        </div>
      </div>

      {/* Caption below the shirt — illustration disclaimer (black).
          Offset overridable by the host, same as the badge above. */}
      <div
        data-stage-caption=""
        style={{
          position: 'absolute',
          bottom: 'var(--stage-caption-bottom, 10px)',
          left: 0,
          right: 0,
          textAlign: 'center',
          pointerEvents: 'none',
          zIndex: 4,
          color: '#141414',
          fontSize: 12,
          fontWeight: 700,
          fontFamily: '"Assistant","Rubik",system-ui,sans-serif',
        }}
      >
        סקיצה להמחשה בלבד
      </div>
    </div>
  );
}
