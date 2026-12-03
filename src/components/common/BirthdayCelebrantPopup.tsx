import React, { useEffect, useState, useCallback } from 'react';
import { Cake, Scale, X } from 'lucide-react';
import {
  subscribeToBirthdayCelebrantPopup,
  type BirthdayCelebrantPopupPayload,
} from '../../utils/birthdayAlerts';

const CELEBRANT_POPUP_DURATION_MS = 7000;

interface BalloonSpec {
  id: string;
  left: string;
  color: string;
  accent: string;
  delay: string;
  duration: string;
  scale: number;
}

const BALLOONS: BalloonSpec[] = [
  { id: 'b1', left: '7%', color: '#0070F2', accent: '#60A5FA', delay: '0s', duration: '4.4s', scale: 0.95 },
  { id: 'b2', left: '19%', color: '#F59E0B', accent: '#FDE68A', delay: '0.25s', duration: '4.1s', scale: 0.85 },
  { id: 'b3', left: '80%', color: '#F43F5E', accent: '#FDA4AF', delay: '0.15s', duration: '4.3s', scale: 0.9 },
  { id: 'b4', left: '91%', color: '#10B981', accent: '#6EE7B7', delay: '0.35s', duration: '4.6s', scale: 0.82 },
  { id: 'b5', left: '13%', color: '#38BDF8', accent: '#BAE6FD', delay: '0.5s', duration: '4.2s', scale: 0.78 },
  { id: 'b6', left: '85%', color: '#F59E0B', accent: '#FDE68A', delay: '0.45s', duration: '4.5s', scale: 0.88 },
];

interface FireworkSpec {
  id: string;
  positionClass: string;
  primaryColor: string;
  secondaryColor: string;
  delay: string;
  size: number;
}

const FIREWORKS: FireworkSpec[] = [
  { id: 'fw1', positionClass: 'top-6 left-6 sm:top-10 sm:left-14', primaryColor: '#F59E0B', secondaryColor: '#60A5FA', delay: '0s', size: 112 },
  { id: 'fw2', positionClass: 'top-8 right-6 sm:top-12 sm:right-16', primaryColor: '#F43F5E', secondaryColor: '#FDE68A', delay: '0.35s', size: 104 },
  { id: 'fw3', positionClass: 'bottom-10 left-8 sm:bottom-14 sm:left-20', primaryColor: '#10B981', secondaryColor: '#38BDF8', delay: '0.6s', size: 96 },
  { id: 'fw4', positionClass: 'bottom-8 right-8 sm:bottom-14 sm:right-20', primaryColor: '#38BDF8', secondaryColor: '#F59E0B', delay: '0.2s', size: 108 },
];

const FireworkBurstSvg: React.FC<{
  primaryColor: string;
  secondaryColor: string;
  size: number;
  className?: string;
  style?: React.CSSProperties;
}> = ({ primaryColor, secondaryColor, size, className = '', style }) => {
  const rays = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="none"
      aria-hidden="true"
      className={className}
      style={style}
    >
      <circle cx="50" cy="50" r="4.5" fill={secondaryColor} />
      {rays.map((deg, index) => {
        const rad = (deg * Math.PI) / 180;
        const inner = index % 2 === 0 ? 13 : 16;
        const outer = index % 2 === 0 ? 41 : 33;
        const x1 = 50 + Math.cos(rad) * inner;
        const y1 = 50 + Math.sin(rad) * inner;
        const x2 = 50 + Math.cos(rad) * outer;
        const y2 = 50 + Math.sin(rad) * outer;
        const tipX = 50 + Math.cos(rad) * (outer + 5);
        const tipY = 50 + Math.sin(rad) * (outer + 5);
        const stroke = index % 2 === 0 ? primaryColor : secondaryColor;
        return (
          <g key={deg}>
            <line
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke={stroke}
              strokeWidth={index % 2 === 0 ? '2.4' : '1.8'}
              strokeLinecap="round"
            />
            <circle cx={tipX} cy={tipY} r={index % 2 === 0 ? 2.4 : 1.8} fill={stroke} />
          </g>
        );
      })}
    </svg>
  );
};

const BalloonSvg: React.FC<{ color: string; accent: string; scale?: number }> = ({
  color,
  accent,
  scale = 1,
}) => (
  <svg
    width={Math.round(54 * scale)}
    height={Math.round(92 * scale)}
    viewBox="0 0 54 92"
    fill="none"
    aria-hidden="true"
  >
    <path
      d="M27 57 C25 65, 30 73, 26 82 C24 86, 27 89, 27 91"
      stroke="rgba(255,255,255,0.65)"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
    <ellipse cx="27" cy="27" rx="20" ry="25" fill={color} />
    <path d="M27 52 L23 57 L31 57 Z" fill={color} />
    <path
      d="M17 16 C15 21, 15 28, 18 33"
      stroke={accent}
      strokeWidth="2.4"
      strokeLinecap="round"
      opacity="0.85"
    />
  </svg>
);

export const BirthdayCelebrantPopup: React.FC = () => {
  const [popup, setPopup] = useState<BirthdayCelebrantPopupPayload | null>(null);
  const [logoErrorStep, setLogoErrorStep] = useState<number>(0);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  const firmLogoSrc =
    logoErrorStep === 0
      ? '/logo.png'
      : logoErrorStep === 1
      ? '/mk_firm_logo.png'
      : logoErrorStep === 2
      ? '/seal.png'
      : null;

  const dismiss = useCallback(() => {
    setPopup(null);
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeToBirthdayCelebrantPopup((payload) => {
      setLogoErrorStep(0);
      setPopup(payload);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event: MediaQueryListEvent) => setPrefersReducedMotion(event.matches);
    setPrefersReducedMotion(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!popup) return undefined;

    const autoCloseTimer = window.setTimeout(() => {
      setPopup(null);
    }, CELEBRANT_POPUP_DURATION_MS);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setPopup(null);
      }
    };

    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.clearTimeout(autoCloseTimer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [popup]);

  if (!popup) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="birthday-celebrant-heading"
      onClick={dismiss}
      className="fixed inset-0 z-[10000] flex items-center justify-center p-4 sm:p-6 bg-slate-950/65 backdrop-blur-xs overflow-hidden cursor-pointer"
    >
      {/* Festive Fireworks Layer */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
        {FIREWORKS.map((fw) => (
          <div
            key={fw.id}
            className={`absolute ${fw.positionClass} ${
              prefersReducedMotion ? 'opacity-80' : 'mk-bday-firework-burst'
            }`}
            style={prefersReducedMotion ? undefined : { animationDelay: fw.delay }}
          >
            <FireworkBurstSvg
              primaryColor={fw.primaryColor}
              secondaryColor={fw.secondaryColor}
              size={fw.size}
            />
          </div>
        ))}

        {/* Festive Balloons Layer */}
        {BALLOONS.map((balloon) => (
          <div
            key={balloon.id}
            className={`absolute ${
              prefersReducedMotion ? 'bottom-6 opacity-85' : 'bottom-[-110px] mk-bday-balloon-float'
            }`}
            style={{
              left: balloon.left,
              animationDelay: prefersReducedMotion ? undefined : balloon.delay,
              animationDuration: prefersReducedMotion ? undefined : balloon.duration,
            }}
          >
            <BalloonSvg color={balloon.color} accent={balloon.accent} scale={balloon.scale} />
          </div>
        ))}
      </div>

      {/* Large Centered Celebration Card */}
      <div
        onClick={dismiss}
        className={`relative z-10 w-full max-w-2xl max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain rounded-2xl bg-white dark:bg-[#1B2430] border border-[#BFDBFE] dark:border-[#2E435C] shadow-[0_28px_72px_-12px_rgba(15,23,42,0.55)] ${
          prefersReducedMotion ? '' : 'mk-bday-card-enter'
        }`}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            dismiss();
          }}
          aria-label="Close birthday greeting"
          className="absolute right-3.5 top-3.5 z-20 w-10 h-10 rounded-xl flex items-center justify-center text-white/85 hover:text-white hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white transition-colors cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Celebratory Banner with Prominent Firm Logo */}
        <div className="relative px-6 sm:px-10 pt-9 sm:pt-11 pb-8 sm:pb-9 bg-gradient-to-br from-[#0F2942] via-[#0057D2] to-[#0070F2] text-center text-white overflow-hidden">
          <div className="pointer-events-none absolute -top-6 -left-6 opacity-40" aria-hidden="true">
            <FireworkBurstSvg primaryColor="#FDE68A" secondaryColor="#60A5FA" size={112} />
          </div>
          <div className="pointer-events-none absolute -bottom-6 -right-6 opacity-40" aria-hidden="true">
            <FireworkBurstSvg primaryColor="#FDA4AF" secondaryColor="#F59E0B" size={112} />
          </div>

          <div className="relative z-10 flex flex-col items-center space-y-5">
            <div className="relative">
              <div className="w-24 h-24 sm:w-32 sm:h-32 rounded-3xl bg-white p-3.5 sm:p-4 ring-4 ring-white/25 shadow-[0_14px_36px_-8px_rgba(15,23,42,0.45)] flex items-center justify-center overflow-hidden">
                {firmLogoSrc ? (
                  <img
                    src={firmLogoSrc}
                    alt="Muhumuza - Kiiza Advocates"
                    referrerPolicy="no-referrer"
                    onError={() => setLogoErrorStep((s) => s + 1)}
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <Scale className="w-12 h-12 sm:w-14 sm:h-14 text-[#0070F2]" />
                )}
              </div>
              <div
                aria-hidden="true"
                className="absolute -bottom-2 -right-2 w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-[#0F2942] border-2 border-white/80 flex items-center justify-center shadow-md"
              >
                <Cake className="w-4 h-4 sm:w-5 sm:h-5 text-[#FDE68A]" />
              </div>
            </div>

            <h2
              id="birthday-celebrant-heading"
              className="font-display text-2xl sm:text-4xl font-extrabold tracking-tight text-white leading-tight text-balance max-w-lg"
            >
              Happy Birthday, {popup.name}!
            </h2>
          </div>
        </div>

        {/* Name-Only Warm Greeting Body */}
        <div className="px-6 sm:px-10 py-6 sm:py-8 text-center space-y-4">
          <p className="text-sm sm:text-lg font-medium text-[#1D2D3E] dark:text-slate-100 leading-relaxed max-w-lg mx-auto">
            Wishing you a wonderful birthday and a bright, joyful year ahead filled with good health and happiness!
          </p>

          <p className="text-xs sm:text-sm font-semibold text-[#0057D2] dark:text-[#60A5FA]">
            Muhumuza - Kiiza Advocates
          </p>

          <p className="text-xs text-[#556B82] dark:text-slate-400">
            Click anywhere or press Esc to close
          </p>
        </div>
      </div>
    </div>
  );
};

export default BirthdayCelebrantPopup;
