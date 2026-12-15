import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Sparkles, X } from 'lucide-react';
import {
  hasBirthdayGreetingBeenShown,
  isBirthdayToday,
  markBirthdayGreetingShown,
  prefersReducedMotion,
  verifyAdminSessionSilently,
} from '../lib/birthdayGreeting';

export const BIRTHDAY_HEADLINE = '🎉 יום הולדת שמח, איילה! 🎂';
export const BIRTHDAY_SUBLINE = 'מאחלים לך שנה מלאה באהבה, בריאות והצלחה 💐';
export const BIRTHDAY_AUTO_DISMISS_MS = 10_000;

const CONFETTI_DURATION_MS = 4_200;
const CONFETTI_FADE_START_MS = 3_000;
const CONFETTI_PARTICLE_COUNT = 120;
const CONFETTI_COLORS = [
  '#d4af37', // Gold
  '#e11d48', // Rose
  '#fb7185', // Coral
  '#f3e5ab', // Champagne
  '#10b981', // Emerald
  '#8b5cf6', // Violet
];

interface ConfettiParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  width: number;
  height: number;
  color: string;
  rotation: number;
  rotationSpeed: number;
  tiltAngle: number;
  tiltSpeed: number;
  shape: 'rect' | 'circle' | 'ribbon';
  swayPhase: number;
  swayAmplitude: number;
}

function createConfettiParticles(viewportWidth: number, viewportHeight: number): ConfettiParticle[] {
  const particles: ConfettiParticle[] = [];

  for (let i = 0; i < CONFETTI_PARTICLE_COUNT; i++) {
    const color = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
    const shapeRoll = i % 5;
    const shape: ConfettiParticle['shape'] =
      shapeRoll === 0 ? 'circle' : shapeRoll === 1 ? 'ribbon' : 'rect';

    // Split between celebratory top-center burst and soft top-edge shower
    const isBurst = i < CONFETTI_PARTICLE_COUNT * 0.55;
    let x: number;
    let y: number;
    let vx: number;
    let vy: number;

    if (isBurst) {
      const originX = viewportWidth * (0.25 + Math.random() * 0.5);
      const originY = viewportHeight * (0.18 + Math.random() * 0.16);
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.9;
      const speed = 3.2 + Math.random() * 6.4;
      x = originX;
      y = originY;
      vx = Math.cos(angle) * speed;
      vy = Math.sin(angle) * speed - 1.2;
    } else {
      x = Math.random() * viewportWidth;
      y = -20 - Math.random() * (viewportHeight * 0.35);
      vx = (Math.random() - 0.5) * 2.2;
      vy = 1.6 + Math.random() * 2.8;
    }

    particles.push({
      x,
      y,
      vx,
      vy,
      width: shape === 'ribbon' ? 4 + Math.random() * 3 : 6 + Math.random() * 6,
      height: shape === 'ribbon' ? 14 + Math.random() * 8 : 5 + Math.random() * 5,
      color,
      rotation: Math.random() * Math.PI * 2,
      rotationSpeed: (Math.random() - 0.5) * 0.16,
      tiltAngle: Math.random() * Math.PI * 2,
      tiltSpeed: 0.06 + Math.random() * 0.09,
      shape,
      swayPhase: Math.random() * Math.PI * 2,
      swayAmplitude: 0.4 + Math.random() * 0.9,
    });
  }

  return particles;
}

const ConfettiCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
    if (!ctx) return;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resizeCanvas = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);

    const particles = createConfettiParticles(width, height);
    const startTime = performance.now();
    let lastTime = startTime;
    let rafId = 0;

    const renderFrame = (now: number) => {
      const elapsed = now - startTime;
      if (elapsed >= CONFETTI_DURATION_MS) {
        ctx.clearRect(0, 0, width, height);
        return;
      }

      const dt = Math.min((now - lastTime) / 16.667, 2.5);
      lastTime = now;

      const globalAlpha =
        elapsed < CONFETTI_FADE_START_MS
          ? 1
          : Math.max(
              0,
              1 - (elapsed - CONFETTI_FADE_START_MS) / (CONFETTI_DURATION_MS - CONFETTI_FADE_START_MS)
            );

      ctx.clearRect(0, 0, width, height);
      ctx.globalAlpha = globalAlpha;

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        p.vy += 0.14 * dt; // Gravity
        p.vx *= Math.pow(0.99, dt); // Gentle air drag
        p.vy *= Math.pow(0.992, dt);
        p.swayPhase += 0.05 * dt;
        p.x += (p.vx + Math.sin(p.swayPhase) * p.swayAmplitude) * dt;
        p.y += p.vy * dt;
        p.rotation += p.rotationSpeed * dt;
        p.tiltAngle += p.tiltSpeed * dt;

        if (p.y > height + 30) {
          continue;
        }

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        const tumbleScale = Math.cos(p.tiltAngle);
        ctx.scale(1, Math.abs(tumbleScale) < 0.2 ? 0.2 : tumbleScale);
        ctx.fillStyle = p.color;

        if (p.shape === 'circle') {
          ctx.beginPath();
          ctx.arc(0, 0, p.width * 0.45, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillRect(-p.width / 2, -p.height / 2, p.width, p.height);
        }

        ctx.restore();
      }

      ctx.globalAlpha = 1;
      rafId = window.requestAnimationFrame(renderFrame);
    };

    rafId = window.requestAnimationFrame(renderFrame);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resizeCanvas);
      ctx.clearRect(0, 0, width, height);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      data-testid="birthday-confetti-canvas"
      aria-hidden="true"
      className="fixed inset-0 pointer-events-none z-10"
    />
  );
};

export interface BirthdayGreetingProps {
  authTrigger?: number;
  checkSession?: () => Promise<{ authenticated?: boolean } | null | undefined>;
  nowProvider?: () => Date;
}

export const BirthdayGreeting: React.FC<BirthdayGreetingProps> = ({
  authTrigger,
  checkSession,
  nowProvider,
}) => {
  const [isVisible, setIsVisible] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  const checkSessionRef = useRef(checkSession);
  const nowProviderRef = useRef(nowProvider);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  checkSessionRef.current = checkSession;
  nowProviderRef.current = nowProvider;

  const dismiss = useCallback(() => {
    setIsVisible(false);
  }, []);

  // Gating lifecycle: runs on mount and whenever authTrigger changes
  useEffect(() => {
    let cancelled = false;

    const now = nowProviderRef.current ? nowProviderRef.current() : new Date();
    if (!isBirthdayToday(now)) {
      return;
    }

    if (hasBirthdayGreetingBeenShown()) {
      return;
    }

    void verifyAdminSessionSilently(checkSessionRef.current).then((authenticated) => {
      if (cancelled || authenticated !== true) {
        return;
      }

      markBirthdayGreetingShown();
      setReducedMotion(prefersReducedMotion());
      setIsVisible(true);
    });

    return () => {
      cancelled = true;
    };
  }, [authTrigger]);

  // Auto-dismiss timer and Escape key handler while visible
  useEffect(() => {
    if (!isVisible) return;

    const autoDismissTimer = window.setTimeout(() => {
      setIsVisible(false);
    }, BIRTHDAY_AUTO_DISMISS_MS);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setIsVisible(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);

    // Move keyboard focus gently to the close button without scrolling or locking body overflow
    const focusTimer = window.setTimeout(() => {
      closeButtonRef.current?.focus({ preventScroll: true });
    }, 20);

    return () => {
      window.clearTimeout(autoDismissTimer);
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isVisible]);

  if (!isVisible || typeof document === 'undefined') {
    return null;
  }

  const overlayMotionClass = reducedMotion ? '' : 'animate-fade-in';
  const cardMotionClass = reducedMotion ? '' : 'animate-zoom-in';

  return createPortal(
    <div
      data-testid="birthday-greeting-overlay"
      dir="rtl"
      onClick={dismiss}
      role="presentation"
      className={`fixed inset-0 z-[950] flex items-center justify-center p-4 sm:p-6 bg-stone-950/55 backdrop-blur-sm ${overlayMotionClass}`}
    >
      {!reducedMotion && <ConfettiCanvas />}

      <div
        data-testid="birthday-greeting-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="birthday-greeting-title"
        aria-describedby="birthday-greeting-subtitle"
        onClick={(e) => e.stopPropagation()}
        className={`relative z-20 w-full max-w-md overflow-hidden rounded-3xl border border-gold-500/45 bg-[#fffdf8] text-stone-900 shadow-[0_24px_70px_-15px_rgba(28,25,23,0.45)] ${cardMotionClass}`}
      >
        {/* Top festive accent ribbon */}
        <div
          aria-hidden="true"
          className="h-1.5 w-full bg-gradient-to-l from-gold-500 via-rose-400 to-gold-500"
        />

        {/* Soft decorative ambient glow */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-20 left-1/2 -translate-x-1/2 h-44 w-72 rounded-full bg-amber-200/35 blur-3xl"
        />

        <button
          ref={closeButtonRef}
          type="button"
          data-testid="birthday-greeting-close"
          onClick={dismiss}
          aria-label="סגירת ברכת יום ההולדת"
          className="absolute top-4 left-4 z-30 flex h-9 w-9 items-center justify-center rounded-full border border-stone-200/90 bg-white/90 text-stone-600 shadow-sm transition-colors hover:border-gold-500/60 hover:bg-amber-50 hover:text-stone-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-500"
        >
          <X size={18} />
        </button>

        <div className="relative px-6 pt-9 pb-7 sm:px-8 sm:pt-10 sm:pb-8 text-center">
          <div className="mx-auto mb-4 inline-flex items-center justify-center gap-1.5 rounded-full border border-gold-500/35 bg-amber-50/90 px-3.5 py-1 text-xs font-semibold text-amber-900 shadow-sm">
            <Sparkles size={14} className="text-gold-600 shrink-0" aria-hidden="true" />
            <span>חגיגה מיוחדת</span>
          </div>

          <h2
            id="birthday-greeting-title"
            className="font-serif text-2xl sm:text-3xl font-bold tracking-tight text-stone-900 leading-snug"
          >
            {BIRTHDAY_HEADLINE}
          </h2>

          <div
            aria-hidden="true"
            className="mx-auto my-4 flex items-center justify-center gap-2"
          >
            <span className="h-px w-10 bg-gradient-to-l from-gold-500/70 to-transparent" />
            <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
            <span className="h-px w-10 bg-gradient-to-r from-gold-500/70 to-transparent" />
          </div>

          <p
            id="birthday-greeting-subtitle"
            className="font-sans text-base sm:text-lg text-stone-700 leading-relaxed max-w-sm mx-auto"
          >
            {BIRTHDAY_SUBLINE}
          </p>

          <div className="mt-7">
            <button
              type="button"
              onClick={dismiss}
              className="inline-flex min-w-[140px] items-center justify-center rounded-full bg-gradient-to-l from-gold-500 to-amber-500 px-7 py-2.5 font-sans text-sm sm:text-base font-bold text-stone-950 shadow-md shadow-gold-500/25 transition-colors hover:from-gold-600 hover:to-amber-600 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-600"
            >
              תודה!
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
