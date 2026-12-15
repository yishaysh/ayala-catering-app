import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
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

const CONFETTI_DURATION_MS = 4_600;
const CONFETTI_FADE_START_MS = 3_200;
const CONFETTI_PARTICLE_COUNT = 130;
const CONFETTI_COLORS = [
  '#d4af37', // Antique gold
  '#e9c97a', // Soft champagne
  '#e58c9b', // Warm dusty rose
  '#f4b6c2', // Soft blush
  '#d97757', // Warm peach coral
  '#8aa37c', // Botanical sage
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

    // Blend a celebratory upper-center burst with a gentle falling shower
    const isBurst = i < CONFETTI_PARTICLE_COUNT * 0.55;
    let x: number;
    let y: number;
    let vx: number;
    let vy: number;

    if (isBurst) {
      const originX = viewportWidth * (0.25 + Math.random() * 0.5);
      const originY = viewportHeight * (0.16 + Math.random() * 0.16);
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.9;
      const speed = 3.0 + Math.random() * 6.0;
      x = originX;
      y = originY;
      vx = Math.cos(angle) * speed;
      vy = Math.sin(angle) * speed - 1.2;
    } else {
      x = Math.random() * viewportWidth;
      y = -20 - Math.random() * (viewportHeight * 0.35);
      vx = (Math.random() - 0.5) * 2.0;
      vy = 1.4 + Math.random() * 2.5;
    }

    particles.push({
      x,
      y,
      vx,
      vy,
      width: shape === 'ribbon' ? 4 + Math.random() * 3 : 6 + Math.random() * 5,
      height: shape === 'ribbon' ? 14 + Math.random() * 8 : 5 + Math.random() * 5,
      color,
      rotation: Math.random() * Math.PI * 2,
      rotationSpeed: (Math.random() - 0.5) * 0.14,
      tiltAngle: Math.random() * Math.PI * 2,
      tiltSpeed: 0.05 + Math.random() * 0.08,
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
        p.vy += 0.12 * dt; // Gentle gravity
        p.vx *= Math.pow(0.99, dt); // Soft air drag
        p.vy *= Math.pow(0.992, dt);
        p.swayPhase += 0.045 * dt;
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

/** Delicate botanical gold ornament above the greeting headline */
const BotanicalCrest: React.FC = () => (
  <svg
    viewBox="0 0 120 34"
    fill="none"
    aria-hidden="true"
    className="mx-auto mb-5 h-8 w-28 text-[#b99335]"
  >
    <path
      d="M60 4C61.8 11.5 64.5 14.2 72 16C64.5 17.8 61.8 20.5 60 28C58.2 20.5 55.5 17.8 48 16C55.5 14.2 58.2 11.5 60 4Z"
      fill="currentColor"
      fillOpacity="0.9"
    />
    <path
      d="M42 16C34 16 25 14 14 17M34 15.5C30.5 11.5 25.5 10.5 22 11.5M30 16.5C27 20.5 22.5 22 18.5 21.5"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
    />
    <path
      d="M78 16C86 16 95 14 106 17M86 15.5C89.5 11.5 94.5 10.5 98 11.5M90 16.5C93 20.5 97.5 22 101.5 21.5"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
    />
    <circle cx="8" cy="17" r="1.5" fill="currentColor" fillOpacity="0.65" />
    <circle cx="112" cy="17" r="1.5" fill="currentColor" fillOpacity="0.65" />
  </svg>
);

/** Subtle corner filigree for stationery-card framing */
const CornerFlourish: React.FC<{ className?: string }> = ({ className = '' }) => (
  <svg
    viewBox="0 0 28 28"
    fill="none"
    aria-hidden="true"
    className={`pointer-events-none h-6 w-6 text-[#c9a347]/55 ${className}`}
  >
    <path
      d="M2 26V8C2 4.686 4.686 2 8 2H26"
      stroke="currentColor"
      strokeWidth="1.2"
      strokeLinecap="round"
    />
    <circle cx="7.5" cy="7.5" r="1.4" fill="currentColor" />
  </svg>
);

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
  const cardRef = useRef<HTMLDivElement>(null);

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

    // Move keyboard focus gently to the dialog container without showing a focus ring on the close button
    const focusTimer = window.setTimeout(() => {
      cardRef.current?.focus({ preventScroll: true });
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
      className={`fixed inset-0 z-[950] flex items-center justify-center p-5 sm:p-8 bg-[#1a1612]/65 backdrop-blur-md ${overlayMotionClass}`}
    >
      {!reducedMotion && <ConfettiCanvas />}

      <div
        ref={cardRef}
        tabIndex={-1}
        data-testid="birthday-greeting-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="birthday-greeting-title"
        aria-describedby="birthday-greeting-subtitle"
        onClick={(e) => e.stopPropagation()}
        className={`relative z-20 w-full max-w-[500px] overflow-hidden rounded-[28px] bg-gradient-to-b from-[#fffdf8] via-[#fdf7ea] to-[#f8ecd6] text-[#2a231b] outline-none shadow-[0_32px_90px_-20px_rgba(18,14,10,0.65),0_0_0_1px_rgba(212,175,55,0.45)] ${cardMotionClass}`}
      >
        {/* Warm candlelit ambient glows */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 h-56 w-80 rounded-full bg-[#f5d58c]/35 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 left-1/2 -translate-x-1/2 h-48 w-72 rounded-full bg-[#e9a8b4]/20 blur-3xl"
        />

        {/* Inner gold-foil stationery frame */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-3 rounded-[20px] border border-[#c9a347]/40"
        />

        {/* Delicate corner flourishes */}
        <CornerFlourish className="absolute top-4 right-4 rotate-90" />
        <CornerFlourish className="absolute bottom-4 right-4 rotate-180" />
        <CornerFlourish className="absolute bottom-4 left-4 -rotate-90" />

        {/* Subtle, accessible close button */}
        <button
          type="button"
          data-testid="birthday-greeting-close"
          onClick={dismiss}
          aria-label="סגירת ברכת יום ההולדת"
          className="absolute top-5 left-5 z-30 flex h-8 w-8 items-center justify-center rounded-full text-[#8c7656] transition-colors hover:bg-[#c9a347]/15 hover:text-[#2a231b] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c9a347]/70"
        >
          <X size={18} strokeWidth={1.75} />
        </button>

        {/* Card content */}
        <div className="relative px-7 pt-12 pb-11 sm:px-12 sm:pt-14 sm:pb-12 text-center">
          <BotanicalCrest />

          <h2
            id="birthday-greeting-title"
            className="font-serif text-[1.75rem] sm:text-[2.15rem] font-bold tracking-tight text-[#2a231b] leading-snug text-balance"
          >
            {BIRTHDAY_HEADLINE}
          </h2>

          {/* Ornamental hairline divider */}
          <div
            aria-hidden="true"
            className="mx-auto my-6 flex items-center justify-center gap-3"
          >
            <span className="h-px w-14 bg-gradient-to-l from-[#c9a347]/80 to-transparent" />
            <span className="h-2 w-2 rotate-45 border border-[#c9a347] bg-[#f4d78b]/50" />
            <span className="h-px w-14 bg-gradient-to-r from-[#c9a347]/80 to-transparent" />
          </div>

          <p
            id="birthday-greeting-subtitle"
            className="font-sans text-[1.05rem] sm:text-[1.15rem] font-light text-[#4e4235] leading-relaxed text-balance"
          >
            {BIRTHDAY_SUBLINE}
          </p>

          {/* Warm minimal heart signature */}
          <div aria-hidden="true" className="mt-7 flex items-center justify-center">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              className="h-5 w-5 text-[#d48b99]/80"
            >
              <path
                d="M12 20.25C12 20.25 4 15.1 4 9.25C4 6.55 6.1 4.5 8.65 4.5C10.15 4.5 11.45 5.25 12 6.4C12.55 5.25 13.85 4.5 15.35 4.5C17.9 4.5 20 6.55 20 9.25C20 15.1 12 20.25 12 20.25Z"
                fill="currentColor"
                fillOpacity="0.22"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
