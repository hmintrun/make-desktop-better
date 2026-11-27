import React, { useEffect, useId, useMemo, useState } from 'react';
import type { DockIconStyle, ResolvedTheme } from '../../lib/types';

export type CuratedAppKey =
  | 'code'
  | 'chrome'
  | 'msedge'
  | 'spotify'
  | 'discord'
  | 'explorer'
  | 'antigravity'
  | 'antigravity-ide'
  | 'terminal'
  | 'notion'
  | 'settings'
  | 'start';

export interface SquircleAppIconProps {
  name: string;
  processName?: string;
  targetPath?: string;
  iconKey?: string;
  iconDataUrl?: string | null;
  iconStyle: DockIconStyle;
  theme: ResolvedTheme;
  size?: number;
  active?: boolean;
  hovered?: boolean;
  className?: string;
}

interface CuratedBrandSpec {
  key: CuratedAppKey;
  accent: string;
  colorBg: string;
  darkColorBg?: string;
  glyphColorOnColor?: string;
}

const CURATED_BRANDS: Record<CuratedAppKey, CuratedBrandSpec> = {
  code: {
    key: 'code',
    accent: '#38BDF8',
    colorBg: 'linear-gradient(145deg, #0D2B5B 0%, #0065B3 52%, #1CA3EC 100%)',
  },
  chrome: {
    key: 'chrome',
    accent: '#4285F4',
    colorBg: 'linear-gradient(145deg, #FFFFFF 0%, #F1F5F9 58%, #DBEAFE 100%)',
    darkColorBg: 'linear-gradient(145deg, #F8FAFC 0%, #E2E8F0 65%, #CBD5E1 100%)',
  },
  msedge: {
    key: 'msedge',
    accent: '#22D3EE',
    colorBg: 'linear-gradient(145deg, #0D2558 0%, #0E69B5 48%, #20C997 100%)',
  },
  spotify: {
    key: 'spotify',
    accent: '#1ED760',
    colorBg: 'linear-gradient(145deg, #0C2517 0%, #15803D 46%, #1ED760 100%)',
  },
  discord: {
    key: 'discord',
    accent: '#818CF8',
    colorBg: 'linear-gradient(145deg, #3B42B0 0%, #5865F2 54%, #7983F8 100%)',
  },
  explorer: {
    key: 'explorer',
    accent: '#38BDF8',
    colorBg: 'linear-gradient(145deg, #0C4A6E 0%, #0284C7 48%, #38BDF8 100%)',
  },
  antigravity: {
    key: 'antigravity',
    accent: '#3B82F6',
    colorBg: 'linear-gradient(145deg, #FFFFFF 0%, #F8FAFC 56%, #DBEAFE 100%)',
    darkColorBg: 'linear-gradient(145deg, #F8FAFC 0%, #F1F5F9 62%, #DBEAFE 100%)',
  },
  'antigravity-ide': {
    key: 'antigravity-ide',
    accent: '#38BDF8',
    colorBg: 'linear-gradient(145deg, #0D1017 0%, #131822 54%, #1D2636 100%)',
    darkColorBg: 'linear-gradient(145deg, #0B0D13 0%, #121722 56%, #1B2434 100%)',
  },
  terminal: {
    key: 'terminal',
    accent: '#38BDF8',
    colorBg: 'linear-gradient(145deg, #090E1A 0%, #1E293B 58%, #334155 100%)',
  },
  notion: {
    key: 'notion',
    accent: '#94A3B8',
    colorBg: 'linear-gradient(145deg, #FFFFFF 0%, #F1F5F9 60%, #E2E8F0 100%)',
    darkColorBg: 'linear-gradient(145deg, #27272A 0%, #18181B 65%, #09090B 100%)',
  },
  settings: {
    key: 'settings',
    accent: '#60A5FA',
    colorBg: 'linear-gradient(145deg, #1E293B 0%, #334155 52%, #0F172A 100%)',
  },
  start: {
    key: 'start',
    accent: '#38BDF8',
    colorBg: 'linear-gradient(145deg, #0C3B75 0%, #1D74D8 52%, #38BDF8 100%)',
  },
};

const FALLBACK_ACCENTS = [
  '#38BDF8',
  '#818CF8',
  '#34D399',
  '#F59E0B',
  '#F472B6',
  '#A78BFA',
  '#22D3EE',
];

function extractBaseStem(input?: string): string {
  if (!input) return '';
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return '';
  const parts = trimmed.split(/[\\/]/);
  const last = parts[parts.length - 1] ?? trimmed;
  return last.replace(/\.(exe|lnk|appref-ms|bat|cmd)$/i, '');
}

/**
 * Resolves an application identity to a curated high-craft vector emblem key, or null for HD icon fallback.
 */
export function resolveCuratedAppKey(input: {
  name?: string;
  processName?: string;
  targetPath?: string;
  iconKey?: string;
}): CuratedAppKey | null {
  const explicit = (input.iconKey ?? '').trim().toLowerCase();
  if (explicit) {
    if (explicit in CURATED_BRANDS) return explicit as CuratedAppKey;
    if (explicit === 'antigravity ide' || explicit === 'antigravity_ide') {
      return 'antigravity-ide';
    }
    if (explicit === 'wt' || explicit === 'windowsterminal' || explicit === 'powershell') {
      return 'terminal';
    }
    if (explicit === 'vscode') return 'code';
    if (explicit === 'edge') return 'msedge';
    if (explicit === 'systemsettings') return 'settings';
  }

  const nameLower = (input.name ?? '').trim().toLowerCase();
  const procStem = extractBaseStem(input.processName);
  const pathStem = extractBaseStem(input.targetPath);
  const pathLower = (input.targetPath ?? '').trim().toLowerCase();
  const combined = `${nameLower} ${procStem} ${pathStem} ${pathLower}`;

  if (
    procStem === 'antigravity ide' ||
    procStem === 'antigravity-ide' ||
    procStem === 'antigravity_ide' ||
    pathStem === 'antigravity ide' ||
    pathStem === 'antigravity-ide' ||
    pathStem === 'antigravity_ide' ||
    nameLower.includes('antigravity ide') ||
    nameLower === 'antigravity-ide' ||
    pathLower.includes('\\antigravity ide\\') ||
    pathLower.includes('/antigravity ide/')
  ) {
    return 'antigravity-ide';
  }

  if (
    procStem === 'antigravity' ||
    pathStem === 'antigravity' ||
    nameLower.includes('antigravity') ||
    pathLower.includes('\\antigravity\\') ||
    pathLower.includes('/antigravity/')
  ) {
    return 'antigravity';
  }

  if (
    procStem === 'code' ||
    procStem === 'code - insiders' ||
    pathStem === 'code' ||
    pathStem === 'code - insiders' ||
    nameLower.includes('visual studio code') ||
    nameLower === 'vs code' ||
    nameLower === 'vscode'
  ) {
    return 'code';
  }

  if (
    procStem === 'chrome' ||
    pathStem === 'chrome' ||
    nameLower.includes('google chrome') ||
    nameLower === 'chrome'
  ) {
    return 'chrome';
  }

  if (
    procStem === 'msedge' ||
    pathStem === 'msedge' ||
    nameLower.includes('microsoft edge') ||
    nameLower === 'edge'
  ) {
    return 'msedge';
  }

  if (
    procStem === 'spotify' ||
    pathStem === 'spotify' ||
    nameLower.includes('spotify')
  ) {
    return 'spotify';
  }

  if (
    procStem === 'discord' ||
    procStem === 'discordptb' ||
    procStem === 'discordcanary' ||
    pathStem === 'discord' ||
    nameLower.includes('discord') ||
    pathLower.includes('\\discord\\')
  ) {
    return 'discord';
  }

  if (
    procStem === 'explorer' ||
    pathStem === 'explorer' ||
    nameLower.includes('file explorer') ||
    nameLower.includes('windows explorer') ||
    nameLower === 'explorer'
  ) {
    return 'explorer';
  }

  if (
    procStem === 'windowsterminal' ||
    procStem === 'wt' ||
    procStem === 'powershell' ||
    procStem === 'pwsh' ||
    pathStem === 'windowsterminal' ||
    pathStem === 'wt' ||
    pathStem === 'powershell' ||
    pathStem === 'pwsh' ||
    nameLower.includes('windows terminal') ||
    nameLower.includes('powershell') ||
    nameLower === 'terminal'
  ) {
    return 'terminal';
  }

  if (
    procStem === 'notion' ||
    pathStem === 'notion' ||
    nameLower === 'notion' ||
    pathLower.includes('\\notion\\')
  ) {
    return 'notion';
  }

  if (
    procStem === 'systemsettings' ||
    pathStem === 'systemsettings' ||
    nameLower === 'settings' ||
    nameLower === 'windows settings' ||
    nameLower === 'cài đặt' ||
    pathLower.startsWith('ms-settings:')
  ) {
    return 'settings';
  }

  if (
    nameLower === 'start' ||
    nameLower === 'windows start' ||
    combined.includes('startmenuexperiencehost')
  ) {
    return 'start';
  }

  return null;
}

function hashString(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

function getInitials(name: string): string {
  const cleaned = name.replace(/\.exe$/i, '').trim();
  if (!cleaned) return '?';
  const words = cleaned.split(/[\s_-]+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

interface EmblemProps {
  appKey: CuratedAppKey;
  crystal: boolean;
  bloom: boolean;
  theme: ResolvedTheme;
  accent: string;
  uid: string;
}

function CuratedVectorEmblem({ appKey, crystal, bloom, theme, accent, uid }: EmblemProps) {
  const monoPrimary =
    crystal && bloom
      ? accent
      : theme === 'light'
        ? 'rgba(15, 23, 42, 0.84)'
        : 'rgba(248, 250, 252, 0.92)';
  const monoSecondary =
    crystal && bloom
      ? accent
      : theme === 'light'
        ? 'rgba(15, 23, 42, 0.48)'
        : 'rgba(248, 250, 252, 0.56)';
  const monoSoft =
    crystal && bloom
      ? accent
      : theme === 'light'
        ? 'rgba(15, 23, 42, 0.22)'
        : 'rgba(248, 250, 252, 0.24)';

  switch (appKey) {
    case 'code': {
      const c1 = crystal ? monoPrimary : '#E0F2FE';
      const c2 = crystal ? monoSecondary : '#7DD3FC';
      const c3 = crystal ? monoPrimary : '#FFFFFF';
      return (
        <svg viewBox="0 0 36 36" className="w-[68%] h-[68%] drop-shadow-sm" aria-hidden="true">
          <defs>
            <linearGradient id={`${uid}-code`} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor={c3} />
              <stop offset="100%" stopColor={c2} />
            </linearGradient>
          </defs>
          <path
            d="M25.6 5.2L11.4 18.2L7.3 15.1L5.2 16.4V19.6L7.3 20.9L11.4 17.8L25.6 30.8L30.8 28.3V7.7L25.6 5.2Z"
            fill={crystal ? monoSoft : 'rgba(255,255,255,0.16)'}
          />
          <path
            d="M25.5 5.4L30.6 7.8V28.2L25.5 30.6V5.4Z"
            fill={crystal ? monoPrimary : `url(#${uid}-code)`}
          />
          <path
            d="M25.5 5.4L12.7 17.4L7.7 13.7L5.6 15.1L10.3 18L5.6 20.9L7.7 22.3L12.7 18.6L25.5 30.6V25.1L16.3 18L25.5 10.9V5.4Z"
            fill={c1}
          />
        </svg>
      );
    }

    case 'chrome': {
      return (
        <svg viewBox="0 0 36 36" className="w-[72%] h-[72%] drop-shadow-sm" aria-hidden="true">
          <circle
            cx="18"
            cy="18"
            r="13.5"
            fill="none"
            stroke={crystal ? monoSoft : 'rgba(15,23,42,0.08)'}
            strokeWidth="1.2"
          />
          {/* Top red arc */}
          <path
            d="M18 4.8A13.2 13.2 0 0 1 29.6 11.7H18A6.3 6.3 0 0 0 12.6 14.8L8.1 7A13.1 13.1 0 0 1 18 4.8Z"
            fill={crystal ? monoPrimary : '#EA4335'}
            fillOpacity={crystal ? 0.85 : 0.96}
          />
          {/* Right golden arc */}
          <path
            d="M29.6 11.7A13.2 13.2 0 0 1 18.4 31.2L23.5 22.3A6.3 6.3 0 0 0 24.3 18A6.3 6.3 0 0 0 18 11.7H29.6Z"
            fill={crystal ? monoSecondary : '#FBBC05'}
            fillOpacity={crystal ? 0.65 : 0.96}
          />
          {/* Left emerald arc */}
          <path
            d="M8.1 7L13.1 15.6A6.3 6.3 0 0 0 18 24.3A6.3 6.3 0 0 0 23.5 22.3L18.4 31.2A13.2 13.2 0 0 1 8.1 7Z"
            fill={crystal ? monoSecondary : '#34A853'}
            fillOpacity={crystal ? 0.48 : 0.96}
          />
          {/* Crisp crystal center orb */}
          <circle cx="18" cy="18" r="6.4" fill={crystal ? 'rgba(255,255,255,0.45)' : '#FFFFFF'} />
          <circle
            cx="18"
            cy="18"
            r="4.8"
            fill={crystal ? monoPrimary : '#4285F4'}
          />
          <circle cx="16.4" cy="16.4" r="1.4" fill="rgba(255,255,255,0.55)" />
        </svg>
      );
    }

    case 'msedge': {
      return (
        <svg viewBox="0 0 36 36" className="w-[72%] h-[72%] drop-shadow-sm" aria-hidden="true">
          <defs>
            <linearGradient id={`${uid}-edge-top`} x1="10%" y1="5%" x2="90%" y2="85%">
              <stop offset="0%" stopColor={crystal ? monoPrimary : '#5EEAD4'} />
              <stop offset="55%" stopColor={crystal ? monoPrimary : '#38BDF8'} />
              <stop offset="100%" stopColor={crystal ? monoSecondary : '#3B82F6'} />
            </linearGradient>
            <linearGradient id={`${uid}-edge-bot`} x1="0%" y1="20%" x2="100%" y2="90%">
              <stop offset="0%" stopColor={crystal ? monoSecondary : '#1D4ED8'} />
              <stop offset="100%" stopColor={crystal ? monoPrimary : '#06B6D4'} />
            </linearGradient>
          </defs>
          <path
            d="M30.2 21.8C28.8 26.8 24 30.8 18 30.8C10.9 30.8 5.2 25.1 5.2 18C5.2 10.9 10.9 5.2 18 5.2C24.7 5.2 30.4 10.1 30.8 16.5C30.9 18.5 29.4 19.7 27.6 19.7H17.3C14.9 19.7 13.7 21.4 14.3 23.2C15 25.1 17.5 26 20.5 25.7C23.6 25.4 26.6 24 30.2 21.8Z"
            fill={`url(#${uid}-edge-top)`}
          />
          <path
            d="M12.2 18.8C12.2 14.7 15.5 11.9 19.5 12.2C22.4 12.4 24.4 14.1 24.8 16.2C23.2 15.1 21.1 14.7 18.9 15.1C15.8 15.7 13.7 18.2 14.1 21.3C14.5 24.5 17.7 26.7 21.6 26.4C15.9 28.4 10.4 24.8 12.2 18.8Z"
            fill={`url(#${uid}-edge-bot)`}
            fillOpacity={crystal ? 0.55 : 0.78}
          />
        </svg>
      );
    }

    case 'spotify': {
      const stroke = crystal ? monoPrimary : '#FFFFFF';
      return (
        <svg viewBox="0 0 36 36" className="w-[70%] h-[70%] drop-shadow-sm" aria-hidden="true">
          <circle
            cx="18"
            cy="18"
            r="13.2"
            fill={crystal ? monoSoft : 'rgba(255,255,255,0.16)'}
          />
          <path
            d="M10.4 14.2C15.4 12.6 21.6 13 26.2 15.6"
            fill="none"
            stroke={stroke}
            strokeWidth="2.8"
            strokeLinecap="round"
          />
          <path
            d="M11.6 18.8C15.8 17.5 21 17.9 24.8 20.1"
            fill="none"
            stroke={stroke}
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeOpacity={0.92}
          />
          <path
            d="M12.9 23.1C16.2 22.1 20.4 22.4 23.3 24.1"
            fill="none"
            stroke={stroke}
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeOpacity={0.84}
          />
        </svg>
      );
    }

    case 'discord': {
      const fill = crystal ? monoPrimary : '#FFFFFF';
      const eyeFill = crystal
        ? theme === 'light'
          ? 'rgba(255,255,255,0.9)'
          : 'rgba(15,23,42,0.85)'
        : '#4F5BD5';
      return (
        <svg viewBox="0 0 36 36" className="w-[72%] h-[72%] drop-shadow-sm" aria-hidden="true">
          <path
            d="M25.8 10.6C24.2 9.8 22.5 9.3 20.7 9C20.5 9.4 20.2 9.9 20 10.4C18.7 10.2 17.3 10.2 16 10.4C15.8 9.9 15.5 9.4 15.3 9C13.5 9.3 11.8 9.8 10.2 10.6C7 15.3 6.1 19.9 6.6 24.4C8.6 25.9 10.7 26.8 12.9 27.4C13.4 26.7 13.9 25.9 14.3 25.1C13.5 24.8 12.8 24.4 12.1 24C12.3 23.9 12.5 23.7 12.6 23.6C16.1 25.2 19.9 25.2 23.4 23.6C23.5 23.7 23.7 23.9 23.9 24C23.2 24.4 22.5 24.8 21.7 25.1C22.1 25.9 22.6 26.7 23.1 27.4C25.3 26.8 27.4 25.9 29.4 24.4C30 19.2 28.4 14.6 25.8 10.6Z"
            fill={fill}
          />
          <circle cx="14.2" cy="18.9" r="2.2" fill={eyeFill} />
          <circle cx="21.8" cy="18.9" r="2.2" fill={eyeFill} />
        </svg>
      );
    }

    case 'explorer': {
      return (
        <svg viewBox="0 0 36 36" className="w-[72%] h-[72%] drop-shadow-sm" aria-hidden="true">
          <defs>
            <linearGradient id={`${uid}-fld-back`} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor={crystal ? monoSecondary : '#FDE68A'} />
              <stop offset="100%" stopColor={crystal ? monoSoft : '#F59E0B'} />
            </linearGradient>
            <linearGradient id={`${uid}-fld-front`} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor={crystal ? monoPrimary : '#E0F2FE'} />
              <stop offset="100%" stopColor={crystal ? monoSecondary : '#7DD3FC'} />
            </linearGradient>
          </defs>
          {/* Back amber-tinted folder tab */}
          <path
            d="M5.5 11.2C5.5 9.4 7 8 8.8 8H14.2C15.1 8 15.9 8.4 16.5 9.1L18.1 11H27.2C29 11 30.5 12.4 30.5 14.2V25.2C30.5 27 29 28.5 27.2 28.5H8.8C7 28.5 5.5 27 5.5 25.2V11.2Z"
            fill={`url(#${uid}-fld-back)`}
          />
          {/* Inner crisp document sheet */}
          <rect
            x="8.6"
            y="12.2"
            width="18.8"
            height="5.5"
            rx="1.8"
            fill={crystal ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.88)'}
          />
          {/* Translucent frosted glass front pocket */}
          <rect
            x="5.5"
            y="14.2"
            width="25"
            height="14.3"
            rx="3.4"
            fill={`url(#${uid}-fld-front)`}
            fillOpacity={crystal ? 0.85 : 0.94}
          />
          <line
            x1="8.2"
            y1="16.4"
            x2="27.8"
            y2="16.4"
            stroke="rgba(255,255,255,0.65)"
            strokeWidth="1"
            strokeLinecap="round"
          />
        </svg>
      );
    }

    case 'antigravity': {
      const archPath =
        'M18 5.4C22.1 5.4 24.5 12.6 26.7 20.2C27.9 24.3 29.4 27.1 30.9 28.6C31.7 29.4 31.1 30.7 29.8 30.4C27.6 29.9 25.5 26.6 23.4 22.6C21.7 19.4 20.1 18.2 18 18.2C15.9 18.2 14.3 19.4 12.6 22.6C10.5 26.6 8.4 29.9 6.2 30.4C4.9 30.7 4.3 29.4 5.1 28.6C6.6 27.1 8.1 24.3 9.3 20.2C11.5 12.6 13.9 5.4 18 5.4Z';
      return (
        <svg viewBox="0 0 36 36" className="w-[74%] h-[74%] drop-shadow-sm" aria-hidden="true">
          {crystal ? (
            <path d={archPath} fill={monoPrimary} />
          ) : (
            <>
              <defs>
                <clipPath id={`${uid}-agy-clip`}>
                  <path d={archPath} />
                </clipPath>
                <linearGradient id={`${uid}-agy-base`} x1="50%" y1="0%" x2="50%" y2="100%">
                  <stop offset="0%" stopColor="#F97316" />
                  <stop offset="46%" stopColor="#3B82F6" />
                  <stop offset="100%" stopColor="#2563EB" />
                </linearGradient>
                <radialGradient id={`${uid}-agy-warm`} cx="21.5" cy="9.2" r="13.5" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#EF4444" />
                  <stop offset="45%" stopColor="#F59E0B" />
                  <stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
                </radialGradient>
                <radialGradient id={`${uid}-agy-emerald`} cx="12.2" cy="13.2" r="12.2" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#4ADE80" />
                  <stop offset="52%" stopColor="#06B6D4" stopOpacity="0.82" />
                  <stop offset="100%" stopColor="#3B82F6" stopOpacity="0" />
                </radialGradient>
              </defs>
              <g clipPath={`url(#${uid}-agy-clip)`}>
                <rect x="3" y="4" width="30" height="28" fill={`url(#${uid}-agy-base)`} />
                <rect x="3" y="4" width="30" height="28" fill={`url(#${uid}-agy-emerald)`} />
                <rect x="3" y="4" width="30" height="28" fill={`url(#${uid}-agy-warm)`} />
              </g>
            </>
          )}
        </svg>
      );
    }

    case 'antigravity-ide': {
      const archPath =
        'M18 5.4C22.1 5.4 24.5 12.6 26.7 20.2C27.9 24.3 29.4 27.1 30.9 28.6C31.7 29.4 31.1 30.7 29.8 30.4C27.6 29.9 25.5 26.6 23.4 22.6C21.7 19.4 20.1 18.2 18 18.2C15.9 18.2 14.3 19.4 12.6 22.6C10.5 26.6 8.4 29.9 6.2 30.4C4.9 30.7 4.3 29.4 5.1 28.6C6.6 27.1 8.1 24.3 9.3 20.2C11.5 12.6 13.9 5.4 18 5.4Z';
      const gridStroke = crystal ? monoSoft : 'rgba(148, 163, 184, 0.2)';
      const codeStroke = crystal ? monoPrimary : '#7DD3FC';
      return (
        <svg viewBox="0 0 36 36" className="w-full h-full" aria-hidden="true">
          {/* Dark IDE engineering blueprint grid */}
          <path
            d="M6 0V36M12 0V36M18 0V36M24 0V36M30 0V36M0 6H36M0 12H36M0 18H36M0 24H36M0 30H36"
            fill="none"
            stroke={gridStroke}
            strokeWidth="0.65"
          />
          {/* Framed Antigravity rainbow arch */}
          <g transform="translate(3.24 1.2) scale(0.82)">
            {crystal ? (
              <path d={archPath} fill={monoPrimary} />
            ) : (
              <>
                <defs>
                  <clipPath id={`${uid}-agy-ide-clip`}>
                    <path d={archPath} />
                  </clipPath>
                  <linearGradient id={`${uid}-agy-ide-base`} x1="50%" y1="0%" x2="50%" y2="100%">
                    <stop offset="0%" stopColor="#F97316" />
                    <stop offset="46%" stopColor="#3B82F6" />
                    <stop offset="100%" stopColor="#38BDF8" />
                  </linearGradient>
                  <radialGradient id={`${uid}-agy-ide-warm`} cx="21.5" cy="9.2" r="13.5" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#EF4444" />
                    <stop offset="45%" stopColor="#F59E0B" />
                    <stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
                  </radialGradient>
                  <radialGradient id={`${uid}-agy-ide-emerald`} cx="12.2" cy="13.2" r="12.2" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#4ADE80" />
                    <stop offset="52%" stopColor="#06B6D4" stopOpacity="0.84" />
                    <stop offset="100%" stopColor="#3B82F6" stopOpacity="0" />
                  </radialGradient>
                </defs>
                <g clipPath={`url(#${uid}-agy-ide-clip)`}>
                  <rect x="3" y="4" width="30" height="28" fill={`url(#${uid}-agy-ide-base)`} />
                  <rect x="3" y="4" width="30" height="28" fill={`url(#${uid}-agy-ide-emerald)`} />
                  <rect x="3" y="4" width="30" height="28" fill={`url(#${uid}-agy-ide-warm)`} />
                </g>
              </>
            )}
          </g>
          {/* Crisp IDE code brackets nestled beneath the arch */}
          <path
            d="M16.1 23L13.4 25.5L16.1 28M19.9 23L22.6 25.5L19.9 28"
            fill="none"
            stroke={codeStroke}
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    }

    case 'terminal': {
      const promptStroke = crystal ? monoPrimary : '#38BDF8';
      const cursorFill = crystal ? monoSecondary : '#34D399';
      return (
        <svg viewBox="0 0 36 36" className="w-[70%] h-[70%] drop-shadow-sm" aria-hidden="true">
          <rect
            x="4.5"
            y="6.8"
            width="27"
            height="22.4"
            rx="4.6"
            fill={crystal ? monoSoft : 'rgba(15,23,42,0.45)'}
            stroke={crystal ? monoSecondary : 'rgba(255,255,255,0.28)'}
            strokeWidth="1.3"
          />
          {/* Subtle window dots */}
          <circle cx="9.2" cy="10.8" r="1.1" fill={crystal ? monoSecondary : '#F87171'} />
          <circle cx="12.6" cy="10.8" r="1.1" fill={crystal ? monoSecondary : '#FBBF24'} />
          <circle cx="16" cy="10.8" r="1.1" fill={crystal ? monoSecondary : '#34D399'} />
          {/* >_ prompt */}
          <path
            d="M10.2 16.5L15.4 20.3L10.2 24.1"
            fill="none"
            stroke={promptStroke}
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <rect x="18" y="22.7" width="7.8" height="2.3" rx="1.15" fill={cursorFill} />
        </svg>
      );
    }

    case 'notion': {
      const stroke = crystal
        ? monoPrimary
        : theme === 'light'
          ? '#0F172A'
          : '#F8FAFC';
      const cardFill = crystal
        ? monoSoft
        : theme === 'light'
          ? 'rgba(255,255,255,0.9)'
          : 'rgba(255,255,255,0.1)';
      return (
        <svg viewBox="0 0 36 36" className="w-[70%] h-[70%] drop-shadow-sm" aria-hidden="true">
          <path
            d="M9.2 8.2L22.8 6.8L27.5 10.4V27.2L12.6 29.2L8.5 25.6V9.2C8.5 8.6 8.8 8.2 9.2 8.2Z"
            fill={cardFill}
            stroke={stroke}
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path
            d="M14.4 23.6V13.8L21.9 23.2V13.4"
            fill="none"
            stroke={stroke}
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    }

    case 'settings': {
      const gearColor = crystal ? monoPrimary : '#E2E8F0';
      const hubFill = crystal ? monoSoft : '#38BDF8';
      return (
        <svg viewBox="0 0 36 36" className="w-[70%] h-[70%] drop-shadow-sm" aria-hidden="true">
          <g stroke={gearColor} strokeWidth="2.8" strokeLinecap="round">
            <line x1="18" y1="5.2" x2="18" y2="8.8" />
            <line x1="18" y1="27.2" x2="18" y2="30.8" />
            <line x1="5.2" y1="18" x2="8.8" y2="18" />
            <line x1="27.2" y1="18" x2="30.8" y2="18" />
            <line x1="9" y1="9" x2="11.5" y2="11.5" />
            <line x1="24.5" y1="24.5" x2="27" y2="27" />
            <line x1="27" y1="9" x2="24.5" y2="11.5" />
            <line x1="11.5" y1="24.5" x2="9" y2="27" />
          </g>
          <circle
            cx="18"
            cy="18"
            r="8.4"
            fill={crystal ? 'none' : 'rgba(15,23,42,0.72)'}
            stroke={gearColor}
            strokeWidth="2.8"
          />
          <circle cx="18" cy="18" r="3.6" fill={hubFill} />
        </svg>
      );
    }

    case 'start': {
      const paneFill = crystal ? monoPrimary : '#FFFFFF';
      return (
        <svg viewBox="0 0 36 36" className="w-[62%] h-[62%] drop-shadow-sm" aria-hidden="true">
          <rect x="6" y="6" width="10.8" height="10.8" rx="2.6" fill={paneFill} fillOpacity={0.96} />
          <rect x="19.2" y="6" width="10.8" height="10.8" rx="2.6" fill={paneFill} fillOpacity={0.86} />
          <rect x="6" y="19.2" width="10.8" height="10.8" rx="2.6" fill={paneFill} fillOpacity={0.86} />
          <rect x="19.2" y="19.2" width="10.8" height="10.8" rx="2.6" fill={paneFill} fillOpacity={0.76} />
        </svg>
      );
    }
  }
}

/**
 * Uniform Apple iOS 26 / macOS Liquid Glass Squircle app icon tile.
 * Renders curated high-craft vector emblems for popular apps and frames any custom app's
 * extracted HD PNG inside the exact same optical glass squircle shell, supporting both
 * `squircle-color` and `crystal-mono` aesthetics.
 */
export const SquircleAppIcon = React.memo(function SquircleAppIcon({
  name,
  processName,
  targetPath,
  iconKey,
  iconDataUrl,
  iconStyle,
  theme,
  size = 42,
  active = false,
  hovered = false,
  className = '',
}: SquircleAppIconProps) {
  const uid = useId().replace(/:/g, '');
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [iconDataUrl]);

  const curatedKey = useMemo(
    () => resolveCuratedAppKey({ name, processName, targetPath, iconKey }),
    [name, processName, targetPath, iconKey],
  );

  const isCrystal = iconStyle === 'crystal-mono';
  const bloom = hovered || active;
  const brand = curatedKey ? CURATED_BRANDS[curatedKey] : null;

  const fallbackAccent = useMemo(() => {
    const idx = hashString(`${name}|${processName ?? ''}|${targetPath ?? ''}`) % FALLBACK_ACCENTS.length;
    return FALLBACK_ACCENTS[idx];
  }, [name, processName, targetPath]);

  const accentColor = brand?.accent ?? fallbackAccent;

  const tileStyle = useMemo<React.CSSProperties>(() => {
    const base: React.CSSProperties & { '--squircle-accent'?: string } = {
      width: size,
      height: size,
      '--squircle-accent': accentColor,
    };

    if (!isCrystal) {
      if (brand) {
        base.background =
          theme === 'dark' && brand.darkColorBg ? brand.darkColorBg : brand.colorBg;
      } else {
        base.background =
          theme === 'light'
            ? 'linear-gradient(150deg, rgba(255,255,255,0.88) 0%, rgba(241,245,249,0.72) 60%, rgba(226,232,240,0.68) 100%)'
            : 'linear-gradient(150deg, rgba(51,65,85,0.84) 0%, rgba(30,41,59,0.82) 58%, rgba(15,23,42,0.88) 100%)';
      }
    }
    return base;
  }, [accentColor, brand, isCrystal, size, theme]);

  const hasUsableImage = Boolean(iconDataUrl && !imgFailed);

  return (
    <span
      data-theme={theme}
      data-hovered={hovered ? 'true' : 'false'}
      data-active={active ? 'true' : 'false'}
      data-app-key={curatedKey ?? 'custom'}
      className={`liquid-squircle ${
        isCrystal ? 'liquid-squircle-crystal' : 'liquid-squircle-color'
      } ${className}`}
      style={tileStyle}
    >
      {/* Subtle brand color bloom aura in Crystal Mono mode on hover/active */}
      {isCrystal && bloom && (
        <span
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none transition-opacity duration-200"
          style={{
            background: `radial-gradient(85% 85% at 50% 65%, ${accentColor}38 0%, transparent 72%)`,
          }}
        />
      )}

      {/* Curated vector emblem OR HD extracted PNG OR monogram fallback */}
      {curatedKey ? (
        <span className="relative z-10 flex items-center justify-center w-full h-full">
          <CuratedVectorEmblem
            appKey={curatedKey}
            crystal={isCrystal}
            bloom={bloom}
            theme={theme}
            accent={accentColor}
            uid={uid}
          />
        </span>
      ) : hasUsableImage ? (
        <img
          src={iconDataUrl!}
          alt={name}
          draggable={false}
          onError={() => setImgFailed(true)}
          className={`relative z-10 w-[68%] h-[68%] object-contain select-none pointer-events-none ${
            isCrystal ? 'liquid-squircle-crystal-img' : 'drop-shadow-[0_2px_4px_rgba(15,23,42,0.28)]'
          }`}
        />
      ) : (
        <span
          className="relative z-10 font-semibold tracking-tight select-none"
          style={{
            fontSize: Math.max(12, Math.round(size * 0.34)),
            color: isCrystal
              ? bloom
                ? accentColor
                : theme === 'light'
                  ? 'rgba(15, 23, 42, 0.82)'
                  : 'rgba(248, 250, 252, 0.9)'
              : theme === 'light'
                ? '#0F172A'
                : '#F8FAFC',
          }}
        >
          {getInitials(name)}
        </span>
      )}

      {/* Top Fresnel glass specular bevel reflection */}
      <span aria-hidden="true" className="liquid-squircle-specular z-20" />
    </span>
  );
});

export default SquircleAppIcon;
