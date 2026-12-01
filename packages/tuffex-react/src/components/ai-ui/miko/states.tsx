import type { ReactNode } from 'react'

export const MIKO_STATE_RENDERERS: Record<string, (color: string) => ReactNode> = {
  alert: (color: string) => (
    <g className="cat-body">
      <rect x="2" y="7" width="4" height="2" fill={color} />
      <rect x="14" y="7" width="4" height="2" fill={color} />
      <rect x="1" y="8" width="5" height="1" fill={color} />
      <rect x="14" y="8" width="5" height="1" fill={color} />
      <rect x="3" y="9" width="17" height="2" fill={color} />
      <rect x="2" y="10" width="21" height="2" fill={color} />
      <rect x="2" y="11" width="22" height="2" fill={color} />
      <rect x="2" y="12" width="23" height="3" fill={color} />
      <rect x="3" y="15" width="21" height="2" fill={color} />
      <rect x="5" y="10" width="2" height="3" fill="#000" />
      <rect x="13" y="10" width="2" height="3" fill="#000" />
      <g className="cat-alert-mark">
        <rect x="19" y="1" width="2" height="4" fill="#EF4444" />
        <rect x="19" y="6" width="2" height="2" fill="#EF4444" />
      </g>
    </g>
  ),
  bathing: (color: string) => (
    <g className="cat-body">
      <g className="cat-tail">
        <rect x="23" y="10" width="3" height="2" fill={color} />
        <rect x="24" y="8" width="3" height="3" fill={color} />
      </g>
      <rect x="5" y="6" width="2" height="2" fill={color} />
      <rect x="13" y="6" width="2" height="2" fill={color} />
      <rect x="3" y="8" width="18" height="8" fill={color} />
      <rect x="6" y="11" width="2" height="2" fill="#000" />
      <rect x="12" y="11" width="2" height="1" fill="#000" />
      <g className="paw-bath">
        <rect x="13" y="9" width="3" height="3" fill={color} />
        <rect x="14" y="10" width="2" height="2" fill="#FF76A5" />
      </g>
      <rect x="9" y="13" width="2" height="1" fill="#FF76A5" />
    </g>
  ),
  box: (color: string) => (
    <g className="cat-box">
      <rect x="3" y="9" width="24" height="9" fill="#B48450" />
      <rect x="3" y="9" width="24" height="2" fill="#C99B67" />
      <rect x="3" y="17" width="24" height="1" fill="#8D5C2C" />
      <rect x="1" y="8" width="4" height="2" fill="#C99B67" />
      <rect x="25" y="8" width="4" height="2" fill="#C99B67" />
      <rect x="14" y="13" width="2" height="2" fill="#8D5C2C" />
      <rect x="12" y="12" width="1" height="1" fill="#8D5C2C" />
      <rect x="14" y="11" width="1" height="1" fill="#8D5C2C" />
      <rect x="16" y="11" width="1" height="1" fill="#8D5C2C" />
      <rect x="17" y="12" width="1" height="1" fill="#8D5C2C" />
      <g className="box-peeker">
        <rect x="8" y="4" width="2" height="3" fill={color} />
        <rect x="18" y="4" width="2" height="3" fill={color} />
        <rect x="7" y="7" width="14" height="3" fill={color} />
        <rect x="9" y="7" width="2" height="2" fill="#000" />
        <rect x="17" y="7" width="2" height="2" fill="#000" />
        <rect x="9" y="7" width="1" height="1" fill="#fff" />
        <rect x="17" y="7" width="1" height="1" fill="#fff" />
      </g>
    </g>
  ),
  celebrating: (color: string) => (
    <g className="cat-celebrate">
      <rect x="5" y="5" width="2" height="2" fill={color} />
      <rect x="13" y="5" width="2" height="2" fill={color} />
      <rect x="3" y="7" width="18" height="9" fill={color} />
      <rect x="1" y="6" width="3" height="3" fill="#fff" />
      <rect x="20" y="6" width="3" height="3" fill="#fff" />
      <rect x="6" y="9" width="2" height="1" fill="#000" />
      <rect x="13" y="9" width="2" height="1" fill="#000" />
      <g className="confetti-stream">
        <rect x="3" y="1" width="2" height="2" fill="#FBBF24" />
        <rect x="10" y="2" width="2" height="2" fill="#EC4899" />
        <rect x="16" y="1" width="2" height="2" fill="#06B6D4" />
        <rect x="23" y="3" width="2" height="2" fill="#10B981" />
        <rect x="26" y="1" width="2" height="2" fill="#8B5CF6" />
      </g>
    </g>
  ),
  cheering: (color: string) => (
    <g className="cat-cheer">
      <rect x="6" y="7" width="2" height="2" fill={color} />
      <rect x="14" y="7" width="2" height="2" fill={color} />
      <rect x="4" y="9" width="17" height="7" fill={color} />
      <rect x="7" y="11" width="2" height="2" fill="#000" />
      <rect x="13" y="11" width="2" height="2" fill="#000" />
      <g className="glowstick-pink">
        <rect x="1" y="1" width="2" height="8" fill="#EC4899" />
        <rect x="1" y="8" width="3" height="2" fill="#fff" />
      </g>
      <g className="glowstick-cyan">
        <rect x="22" y="1" width="2" height="8" fill="#06B6D4" />
        <rect x="21" y="8" width="3" height="2" fill="#fff" />
      </g>
    </g>
  ),
  chef: (color: string) => (
    <g className="cat-chef">
      <rect x="5" y="7" width="2" height="2" fill={color} />
      <rect x="13" y="7" width="2" height="2" fill={color} />
      <rect x="4" y="8" width="15" height="8" fill={color} />
      <g className="chef-hat">
        <rect x="6" y="6" width="9" height="2" fill="#E2E8F0" />
        <rect x="5" y="2" width="11" height="4" fill="#FFFFFF" />
        <circle cx="6" cy="2" r="2" fill="#FFFFFF" />
        <circle cx="10.5" cy="1" r="2.5" fill="#FFFFFF" />
        <circle cx="15" cy="2" r="2" fill="#FFFFFF" />
      </g>
      <rect x="6" y="10" width="2" height="2" fill="#000" />
      <rect x="13" y="10" width="2" height="2" fill="#000" />
      <rect x="6" y="10" width="1" height="1" fill="#fff" />
      <rect x="13" y="10" width="1" height="1" fill="#fff" />
      <g className="chef-pan">
        <rect x="16" y="12" width="6" height="2" fill="#18181B" />
        <ellipse cx="25" cy="13" rx="5" ry="2.5" fill="#334155" stroke="#18181B" strokeWidth="0.8" />
        <rect x="14" y="11" width="3" height="2" fill="#fff" />
      </g>
      <g className="tossing-food">
        <ellipse cx="25" cy="7" rx="2.5" ry="1.5" fill="#FBBF24" />
        <circle cx="25" cy="7" r="0.8" fill="#F97316" />
      </g>
    </g>
  ),
  coffee: (color: string) => (
    <g className="cat-coffee">
      <g className="cat-tail">
        <rect x="23" y="10" width="3" height="2" fill={color} />
        <rect x="24" y="8" width="3" height="3" fill={color} />
      </g>
      <rect x="5" y="6" width="2" height="2" fill={color} />
      <rect x="13" y="6" width="2" height="2" fill={color} />
      <rect x="4" y="7" width="4" height="2" fill={color} />
      <rect x="12" y="7" width="4" height="2" fill={color} />
      <rect x="3" y="8" width="14" height="2" fill={color} />
      <rect x="3" y="9" width="17" height="2" fill={color} />
      <rect x="2" y="10" width="19" height="2" fill={color} />
      <rect x="2" y="11" width="21" height="4" fill={color} />
      <rect x="3" y="15" width="19" height="2" fill={color} />
      <rect x="5" y="10" width="3" height="1" fill="#000" />
      <rect x="12" y="10" width="3" height="1" fill="#000" />
      <rect x="3" y="12" width="2" height="1" fill="#FF76A5" />
      <rect x="15" y="12" width="2" height="1" fill="#FF76A5" />
      <g className="coffee-cup">
        <rect x="8" y="11" width="5" height="5" fill="#E2E8F0" />
        <rect x="8" y="11" width="5" height="1" fill="#94A3B8" />
        <rect x="9" y="12" width="3" height="1" fill="#78350F" />
        <rect x="13" y="12" width="2" height="3" fill="none" stroke="#94A3B8" strokeWidth="1" />
        <rect x="7" y="13" width="2" height="2" fill="#fff" />
        <rect x="12" y="13" width="2" height="2" fill="#fff" />
      </g>
      <g className="coffee-steam">
        <rect x="9" y="8" width="1" height="2" fill="#CBD5E1" opacity="0.8" />
        <rect x="11" y="7" width="1" height="3" fill="#CBD5E1" opacity="0.8" />
      </g>
    </g>
  ),
  curious: (color: string) => (
    <g className="cat-curious">
      <g className="cat-tail">
        <rect x="24" y="7" width="2" height="5" fill={color} />
        <rect x="25" y="6" width="2" height="2" fill={color} />
      </g>
      <rect x="3" y="10" width="21" height="7" fill={color} />
      <g className="curious-head">
        <rect x="6" y="5" width="2" height="3" fill={color} />
        <rect x="14" y="7" width="3" height="2" fill={color} />
        <rect x="5" y="7" width="12" height="6" fill={color} />
        <rect x="6" y="9" width="2" height="2" fill="#000" />
        <rect x="12" y="10" width="2" height="2" fill="#000" />
        <rect x="6" y="9" width="1" height="1" fill="#fff" />
        <rect x="12" y="10" width="1" height="1" fill="#fff" />
      </g>
      <g className="question-mark">
        <rect x="19" y="2" width="3" height="1" fill="#F59E0B" />
        <rect x="21" y="3" width="1" height="2" fill="#F59E0B" />
        <rect x="20" y="4" width="1" height="1" fill="#F59E0B" />
        <rect x="20" y="6" width="1" height="1" fill="#F59E0B" />
      </g>
    </g>
  ),
  dancing: (color: string) => (
    <g className="cat-dance">
      <g className="cat-tail-dance">
        <rect x="23" y="6" width="2" height="6" fill={color} />
        <rect x="25" y="4" width="3" height="3" fill={color} />
      </g>
      <rect x="6" y="5" width="2" height="2" fill={color} />
      <rect x="14" y="5" width="2" height="2" fill={color} />
      <rect x="4" y="7" width="17" height="9" fill={color} />
      <rect x="1" y="9" width="3" height="2" fill="#fff" />
      <rect x="21" y="9" width="3" height="2" fill="#fff" />
      <rect x="6" y="9" width="2" height="2" fill="#000" />
      <rect x="13" y="10" width="2" height="1" fill="#000" />
      <g className="dance-note">
        <rect x="2" y="2" width="2" height="2" fill="#8B5CF6" />
        <rect x="3" y="1" width="1" height="3" fill="#8B5CF6" />
      </g>
    </g>
  ),
  demon: (color: string) => (
    <g className="cat-demon">

      <g className="demon-wing-l">
        <rect x="1" y="5" width="2" height="2" fill="#EF4444" />
        <rect x="2" y="7" width="3" height="4" fill="#18181B" />
        <rect x="0" y="8" width="2" height="2" fill="#EF4444" />
      </g>
      <g className="demon-wing-r">
        <rect x="21" y="5" width="2" height="2" fill="#EF4444" />
        <rect x="19" y="7" width="3" height="4" fill="#18181B" />
        <rect x="22" y="8" width="2" height="2" fill="#EF4444" />
      </g>

      <g className="demon-tail">
        <rect x="22" y="10" width="4" height="2" fill="#EF4444" />
        <rect x="25" y="8" width="2" height="3" fill="#EF4444" />
        <polygon points="28,7 32,5 32,9" fill="#EF4444" />
      </g>

      <g className="demon-horns">
        <rect x="4" y="3" width="2" height="3" fill="#EF4444" />
        <rect x="3" y="2" width="2" height="2" fill="#F43F5E" />
        <rect x="14" y="3" width="2" height="3" fill="#EF4444" />
        <rect x="15" y="2" width="2" height="2" fill="#F43F5E" />
      </g>

      <rect x="5" y="6" width="2" height="2" fill={color} />
      <rect x="13" y="6" width="2" height="2" fill={color} />
      <rect x="4" y="7" width="4" height="2" fill={color} />
      <rect x="12" y="7" width="4" height="2" fill={color} />
      <rect x="3" y="8" width="14" height="2" fill={color} />
      <rect x="3" y="9" width="17" height="2" fill={color} />
      <rect x="2" y="10" width="20" height="2" fill={color} />
      <rect x="2" y="11" width="21" height="2" fill={color} />
      <rect x="2" y="12" width="22" height="3" fill={color} />
      <rect x="3" y="15" width="20" height="2" fill={color} />

      <g className="demon-eyes">
        <rect x="5" y="10" width="3" height="2" fill="#EF4444" />
        <rect x="6" y="10" width="1" height="2" fill="#FDE047" />
        <rect x="12" y="10" width="3" height="2" fill="#EF4444" />
        <rect x="13" y="10" width="1" height="2" fill="#FDE047" />
      </g>

      <g className="demon-fangs">
        <rect x="7" y="13" width="6" height="1" fill="#000" />
        <rect x="8" y="14" width="1" height="2" fill="#fff" />
        <rect x="11" y="14" width="1" height="2" fill="#fff" />
      </g>

      <g className="demon-sparkles">
        <rect x="8" y="1" width="1" height="1" fill="#FDE047" />
        <rect x="18" y="1" width="2" height="2" fill="#F43F5E" />
        <rect x="2" y="12" width="1" height="1" fill="#FDE047" />
        <rect x="26" y="13" width="2" height="2" fill="#FDE047" />
      </g>
    </g>
  ),
  dizzy: (color: string) => (
    <g className="cat-body">
      <rect x="5" y="6" width="2" height="2" fill={color} />
      <rect x="13" y="6" width="2" height="2" fill={color} />
      <rect x="3" y="8" width="18" height="8" fill={color} />
      <g className="spiral-eyes">
        <rect x="5" y="10" width="3" height="1" fill="#000" />
        <rect x="7" y="11" width="1" height="1" fill="#000" />
        <rect x="5" y="12" width="2" height="1" fill="#000" />
        <rect x="13" y="10" width="3" height="1" fill="#000" />
        <rect x="15" y="11" width="1" height="1" fill="#000" />
        <rect x="13" y="12" width="2" height="1" fill="#000" />
      </g>
      <g className="dizzy-stars">
        <rect x="9" y="2" width="2" height="2" fill="#FBBF24" />
        <rect x="17" y="3" width="1" height="1" fill="#FBBF24" />
      </g>
    </g>
  ),
  dj: (color: string) => (
    <g className="cat-dj">
      <rect x="5" y="6" width="2" height="2" fill={color} />
      <rect x="13" y="6" width="2" height="2" fill={color} />
      <rect x="4" y="7" width="12" height="9" fill={color} />
      <g className="dj-headphones">
        <path d="M2,9 Q10,2 18,9" fill="none" stroke="#EF4444" strokeWidth="1.8" />
        <rect x="1" y="8" width="3" height="4" rx="1" fill="#1E293B" />
        <rect x="16" y="8" width="3" height="4" rx="1" fill="#1E293B" />
      </g>
      <rect x="5" y="9" width="10" height="2" fill="#06B6D4" />
      <g className="dj-deck">
        <rect x="0" y="14" width="26" height="5" fill="#0F172A" />
        <circle cx="5" cy="16" r="3" fill="#18181B" stroke="#64748B" strokeWidth="0.8" className="vinyl-l" />
        <circle cx="16" cy="16" r="3" fill="#18181B" stroke="#64748B" strokeWidth="0.8" className="vinyl-r" />
        <rect x="4" y="14" width="2" height="2" fill="#fff" className="scratch-hand-l" />
        <rect x="15" y="14" width="2" height="2" fill="#fff" className="scratch-hand-r" />
        <rect x="22" y="15" width="1" height="3" fill="#10B981" className="eq-bar-1" />
        <rect x="24" y="14" width="1" height="4" fill="#F59E0B" className="eq-bar-2" />
      </g>
    </g>
  ),
  eating: (color: string) => (
    <g className="cat-body">
      <rect x="5" y="6" width="2" height="2" fill={color} />
      <rect x="13" y="6" width="2" height="2" fill={color} />
      <rect x="3" y="8" width="19" height="8" fill={color} />
      <rect x="6" y="10" width="2" height="1" fill="#000" />
      <rect x="12" y="10" width="2" height="1" fill="#000" />
      <g className="tasty-fish">
        <rect x="8" y="12" width="6" height="3" fill="#FBBF24" />
        <rect x="14" y="11" width="2" height="4" fill="#F59E0B" />
        <rect x="9" y="13" width="1" height="1" fill="#000" />
      </g>
      <g className="chewing-jaw">
        <rect x="7" y="14" width="3" height="2" fill="#fff" />
        <rect x="12" y="14" width="3" height="2" fill="#fff" />
      </g>
    </g>
  ),
  error: (color: string) => (
    <g className="cat-body">
      <rect x="5" y="6" width="2" height="2" fill={color} />
      <rect x="13" y="6" width="2" height="2" fill={color} />
      <rect x="4" y="7" width="4" height="2" fill={color} />
      <rect x="12" y="7" width="4" height="2" fill={color} />
      <rect x="3" y="8" width="17" height="2" fill={color} />
      <rect x="2" y="10" width="21" height="2" fill={color} />
      <rect x="2" y="11" width="22" height="2" fill={color} />
      <rect x="2" y="12" width="23" height="3" fill={color} />
      <rect x="3" y="15" width="21" height="2" fill={color} />
      <g className="cat-eyes-error">
        <rect x="5" y="10" width="1" height="1" fill="#EF4444" />
        <rect x="7" y="10" width="1" height="1" fill="#EF4444" />
        <rect x="6" y="11" width="1" height="1" fill="#EF4444" />
        <rect x="5" y="12" width="1" height="1" fill="#EF4444" />
        <rect x="7" y="12" width="1" height="1" fill="#EF4444" />
        <rect x="13" y="10" width="1" height="1" fill="#EF4444" />
        <rect x="15" y="10" width="1" height="1" fill="#EF4444" />
        <rect x="14" y="11" width="1" height="1" fill="#EF4444" />
        <rect x="13" y="12" width="1" height="1" fill="#EF4444" />
        <rect x="15" y="12" width="1" height="1" fill="#EF4444" />
      </g>
      <rect x="1" y="9" width="1" height="2" fill="#60A5FA" />
    </g>
  ),
  fallback: (color: string) => (
    <g className="cat-body">
      <g className="cat-tail">
        <rect x="23" y="10" width="3" height="2" fill={color} />
        <rect x="24" y="8" width="3" height="3" fill={color} />
        <rect x="26" y="7" width="2" height="2" fill={color} />
      </g>
      <rect x="5" y="6" width="2" height="2" fill={color} />
      <rect x="13" y="6" width="2" height="2" fill={color} />
      <rect x="4" y="7" width="4" height="2" fill={color} />
      <rect x="12" y="7" width="4" height="2" fill={color} />
      <rect x="3" y="8" width="14" height="2" fill={color} />
      <rect x="3" y="9" width="17" height="2" fill={color} />
      <rect x="2" y="10" width="19" height="2" fill={color} />
      <rect x="2" y="11" width="21" height="4" fill={color} />
      <rect x="3" y="15" width="19" height="2" fill={color} />
      <rect x="5" y="10" width="2" height="2" fill="#000" />
      <rect x="12" y="10" width="2" height="2" fill="#000" />
      <rect x="5" y="10" width="1" height="1" fill="#fff" />
      <rect x="12" y="10" width="1" height="1" fill="#fff" />
      <rect x="8" y="12" width="3" height="1" fill="#000" />
      <rect x="9" y="13" width="1" height="1" fill="#000" />
      <rect x="3" y="12" width="2" height="1" fill="#FF76A5" />
      <rect x="14" y="12" width="2" height="1" fill="#FF76A5" />
    </g>
  ),
  fishing: (color: string) => (
    <g className="cat-fishing">
      <rect x="5" y="7" width="2" height="2" fill={color} />
      <rect x="11" y="7" width="2" height="2" fill={color} />
      <rect x="4" y="8" width="15" height="9" fill={color} />
      <rect x="6" y="9" width="2" height="2" fill="#000" />
      <rect x="11" y="9" width="2" height="2" fill="#000" />
      <rect x="6" y="9" width="1" height="1" fill="#fff" />
      <rect x="11" y="9" width="1" height="1" fill="#fff" />
      <g className="fishing-rod">
        <line x1="14" y1="12" x2="28" y2="4" stroke="#B45309" strokeWidth="1.5" />
        <line x1="28" y1="4" x2="28" y2="14" stroke="#94A3B8" strokeWidth="0.8" strokeDasharray="2,1" />
        <rect x="27" y="13" width="2" height="2" fill="#EF4444" className="fishing-bobber" />
        <rect x="25" y="16" width="6" height="1" fill="#38BDF8" opacity="0.6" />
      </g>
      <g className="jumping-fish">
        <rect x="29" y="10" width="3" height="2" fill="#F97316" />
        <polygon points="32,9 34,11 32,13" fill="#F97316" />
      </g>
    </g>
  ),
  gaming: (color: string) => (
    <g className="cat-body">
      <rect x="6" y="6" width="2" height="2" fill={color} />
      <rect x="14" y="6" width="2" height="2" fill={color} />
      <rect x="4" y="8" width="18" height="8" fill={color} />
      <rect x="7" y="10" width="2" height="2" fill="#000" />
      <rect x="13" y="10" width="2" height="2" fill="#000" />
      <rect x="8" y="10" width="1" height="1" fill="#38BDF8" />
      <rect x="14" y="10" width="1" height="1" fill="#38BDF8" />
      <g className="gamepad">
        <rect x="6" y="12" width="12" height="4" fill="#374151" />
        <rect x="7" y="13" width="2" height="2" fill="#06B6D4" />
        <rect x="15" y="13" width="2" height="2" fill="#EF4444" />
        <rect x="6" y="13" width="2" height="2" fill="#fff" />
        <rect x="16" y="13" width="2" height="2" fill="#fff" />
      </g>
    </g>
  ),
  guitar: (color: string) => (
    <g className="cat-guitar">
      <g className="cat-tail-guitar">
        <rect x="23" y="10" width="3" height="2" fill={color} />
        <rect x="24" y="8" width="3" height="3" fill={color} />
        <rect x="26" y="6" width="2" height="3" fill={color} />
      </g>
      <rect x="5" y="6" width="2" height="2" fill={color} />
      <rect x="13" y="6" width="2" height="2" fill={color} />
      <rect x="4" y="7" width="4" height="2" fill={color} />
      <rect x="12" y="7" width="4" height="2" fill={color} />
      <rect x="3" y="8" width="18" height="8" fill={color} />
      <rect x="5" y="9" width="2" height="2" fill="#000" />
      <rect x="13" y="9" width="2" height="2" fill="#000" />
      <rect x="5" y="9" width="1" height="1" fill="#fff" />
      <rect x="13" y="9" width="1" height="1" fill="#fff" />
      <rect x="8" y="11" width="3" height="1" fill="#000" />
      <g className="guitar-instrument">
        <rect x="1" y="9" width="2" height="2" fill="#B45309" />
        <rect x="3" y="10" width="6" height="2" fill="#D97706" />
        <rect x="9" y="9" width="6" height="6" fill="#DC2626" />
        <rect x="10" y="8" width="4" height="8" fill="#DC2626" />
        <circle cx="12" cy="12" r="1.5" fill="#18181B" />
        <rect x="3" y="11" width="10" height="0.5" fill="#FDE047" />
        <rect x="11" y="10" width="2" height="2" fill="#fff" className="strum-paw" />
        <rect x="4" y="11" width="2" height="2" fill="#fff" />
      </g>
      <g className="guitar-notes">
        <rect x="17" y="4" width="2" height="2" fill="#EC4899" />
        <rect x="19" y="3" width="1" height="3" fill="#EC4899" />
        <rect x="22" y="6" width="2" height="2" fill="#3B82F6" />
        <rect x="24" y="5" width="1" height="3" fill="#3B82F6" />
      </g>
    </g>
  ),
  hacking: (color: string) => (
    <g className="cat-body">
      <rect x="5" y="6" width="2" height="2" fill={color} />
      <rect x="13" y="6" width="2" height="2" fill={color} />
      <rect x="3" y="8" width="19" height="8" fill={color} />
      <g className="sunglasses">
        <rect x="4" y="10" width="12" height="3" fill="#111827" />
        <rect x="6" y="10" width="2" height="1" fill="#10B981" />
        <rect x="12" y="10" width="2" height="1" fill="#10B981" />
      </g>
      <g className="hack-matrix">
        <rect x="1" y="14" width="8" height="2" fill="#064E3B" />
        <rect x="2" y="14" width="1" height="1" fill="#34D399" />
        <rect x="5" y="14" width="2" height="1" fill="#34D399" />
        <rect x="3" y="15" width="2" height="1" fill="#10B981" />
      </g>
      <g className="hack-paws">
        <rect x="3" y="13" width="3" height="2" fill="#fff" opacity="0.8" />
        <rect x="6" y="12" width="3" height="2" fill="#fff" opacity="0.9" />
      </g>
    </g>
  ),
  heart: (color: string) => (
    <g className="cat-heart">
      <g className="cat-tail">
        <rect x="23" y="10" width="3" height="2" fill={color} />
        <rect x="24" y="8" width="3" height="3" fill={color} />
      </g>
      <rect x="5" y="6" width="2" height="2" fill={color} />
      <rect x="13" y="6" width="2" height="2" fill={color} />
      <rect x="4" y="7" width="4" height="2" fill={color} />
      <rect x="12" y="7" width="4" height="2" fill={color} />
      <rect x="3" y="8" width="18" height="8" fill={color} />
      <path d="M5,10 Q6.5,8.5 8,10" fill="none" stroke="#000" strokeWidth="1.2" />
      <path d="M12,10 Q13.5,8.5 15,10" fill="none" stroke="#000" strokeWidth="1.2" />
      <rect x="4" y="11" width="3" height="2" fill="#FB7185" />
      <rect x="13" y="11" width="3" height="2" fill="#FB7185" />
      <rect x="8" y="13" width="2" height="2" fill="#fff" />
      <rect x="11" y="13" width="2" height="2" fill="#fff" />
      <g className="floating-heart-stream">
        <path d="M18,6 A2,2 0 0,1 21,6 A2,2 0 0,1 24,6 Q24,9 21,11 Q18,9 18,6 Z" fill="#F43F5E" className="heart-big" />
        <path d="M25,2 A1.5,1.5 0 0,1 27,2 A1.5,1.5 0 0,1 29,2 Q29,4 27,5 Q25,4 25,2 Z" fill="#FB7185" className="heart-small" />
      </g>
    </g>
  ),
  idle: (color: string) => (
    <g className="cat-body">
      <g className="cat-tail">
        <rect x="23" y="10" width="3" height="2" fill={color} />
        <rect x="24" y="8" width="3" height="3" fill={color} />
        <rect x="23" y="7" width="2" height="2" fill={color} />
      </g>
      <rect x="5" y="6" width="2" height="2" fill={color} />
      <rect x="13" y="6" width="2" height="2" fill={color} />
      <rect x="4" y="7" width="4" height="2" fill={color} />
      <rect x="12" y="7" width="4" height="2" fill={color} />
      <rect x="3" y="8" width="14" height="2" fill={color} />
      <rect x="3" y="9" width="17" height="2" fill={color} />
      <rect x="2" y="10" width="20" height="2" fill={color} />
      <rect x="2" y="11" width="22" height="2" fill={color} />
      <rect x="2" y="12" width="23" height="3" fill={color} />
      <rect x="3" y="15" width="21" height="2" fill={color} />
      <g className="cat-eyes">
        <rect x="5" y="11" width="2" height="2" fill="#000" />
        <rect x="13" y="11" width="2" height="2" fill="#000" />
      </g>
      <rect x="8" y="13" width="1" height="1" fill="#000" />
      <rect x="10" y="13" width="1" height="1" fill="#000" />
      <rect x="9" y="14" width="1" height="1" fill="#000" />
    </g>
  ),
  juggling: (color: string) => (
    <g className="cat-body">
      <rect x="5" y="7" width="2" height="2" fill={color} />
      <rect x="13" y="7" width="2" height="2" fill={color} />
      <rect x="4" y="8" width="4" height="2" fill={color} />
      <rect x="12" y="8" width="4" height="2" fill={color} />
      <rect x="3" y="9" width="16" height="2" fill={color} />
      <rect x="2" y="11" width="20" height="5" fill={color} />
      <g className="juggle-ball-1">
        <rect x="6" y="2" width="3" height="3" fill="#10B981" />
      </g>
      <g className="juggle-ball-2">
        <rect x="14" y="1" width="3" height="3" fill="#3B82F6" />
      </g>
      <g className="juggle-ball-3">
        <rect x="21" y="3" width="3" height="3" fill="#F59E0B" />
      </g>
      <rect x="6" y="11" width="2" height="2" fill="#000" />
      <rect x="13" y="11" width="2" height="2" fill="#000" />
    </g>
  ),
  magic: (color: string) => (
    <g className="cat-magic">
      <g className="cat-tail">
        <rect x="23" y="10" width="3" height="2" fill={color} />
        <rect x="24" y="8" width="3" height="3" fill={color} />
      </g>
      <g className="wizard-hat">
        <polygon points="4,7 16,7 10,1" fill="#4C1D95" />
        <rect x="3" y="6" width="14" height="2" fill="#6D28D9" />
        <polygon points="10,1 12,0 12,2" fill="#FDE047" />
      </g>
      <rect x="3" y="8" width="18" height="8" fill={color} />
      <rect x="6" y="10" width="2" height="2" fill="#000" />
      <rect x="13" y="10" width="2" height="2" fill="#000" />
      <rect x="6" y="10" width="1" height="1" fill="#fff" />
      <rect x="13" y="10" width="1" height="1" fill="#fff" />
      <g className="magic-wand">
        <line x1="15" y1="13" x2="26" y2="4" stroke="#78350F" strokeWidth="1.5" />
        <circle cx="27" cy="3" r="2.5" fill="#38BDF8" />
      </g>
      <g className="magic-sparkles">
        <rect x="24" y="0" width="2" height="2" fill="#FDE047" />
        <rect x="30" y="3" width="2" height="2" fill="#EC4899" />
        <rect x="27" y="7" width="1" height="1" fill="#A855F7" />
        <rect x="22" y="2" width="1" height="1" fill="#38BDF8" />
      </g>
    </g>
  ),
  ninja: (color: string) => (
    <g className="cat-ninja">
      <rect x="4" y="8" width="2" height="2" fill={color} />
      <rect x="12" y="8" width="2" height="2" fill={color} />
      <rect x="3" y="9" width="18" height="7" fill={color} />
      <rect x="21" y="9" width="3" height="2" fill={color} />
      <rect x="23" y="7" width="2" height="3" fill={color} />
      <rect x="2" y="9" width="15" height="2" fill="#18181B" />
      <rect x="7" y="9" width="4" height="2" fill="#E4E4E7" />
      <g className="ninja-ribbon">
        <rect x="0" y="8" width="3" height="1" fill="#EF4444" />
        <rect x="1" y="7" width="2" height="1" fill="#EF4444" />
      </g>
      <rect x="5" y="11" width="3" height="1" fill="#FDE047" />
      <rect x="11" y="11" width="3" height="1" fill="#FDE047" />
      <rect x="6" y="11" width="1" height="1" fill="#000" />
      <rect x="12" y="11" width="1" height="1" fill="#000" />
      <g className="ninja-shuriken">
        <polygon points="18,12 21,11 20,14 23,13 20,15 21,17 18,15 16,16 17,14 15,13" fill="#94A3B8" />
      </g>
    </g>
  ),
  peeking: (color: string) => (
    <g className="cat-peek">

      <rect x="2" y="16" width="32" height="3" fill="#3F3F46" />
      <rect x="2" y="16" width="32" height="1" fill="#71717A" />

      <rect x="11" y="7" width="2" height="3" fill={color} />
      <rect x="21" y="7" width="2" height="3" fill={color} />
      <rect x="9" y="10" width="16" height="6" fill={color} />
      <g className="peek-eyes">
        <rect x="12" y="11" width="2" height="2" fill="#000" />
        <rect x="20" y="11" width="2" height="2" fill="#000" />
        <rect x="12" y="11" width="1" height="1" fill="#fff" />
        <rect x="20" y="11" width="1" height="1" fill="#fff" />
      </g>
      <rect x="15" y="13" width="4" height="1" fill="#000" />

      <rect x="11" y="15" width="3" height="2" fill="#fff" />
      <rect x="20" y="15" width="3" height="2" fill="#fff" />
    </g>
  ),
  purring: (color: string) => (
    <g className="cat-purr">
      <g className="cat-tail">
        <rect x="23" y="11" width="3" height="2" fill={color} />
        <rect x="24" y="9" width="3" height="3" fill={color} />
      </g>
      <rect x="5" y="7" width="2" height="2" fill={color} />
      <rect x="13" y="7" width="2" height="2" fill={color} />
      <rect x="3" y="9" width="21" height="7" fill={color} />
      <rect x="6" y="11" width="2" height="1" fill="#000" />
      <rect x="12" y="11" width="2" height="1" fill="#000" />
      <rect x="4" y="12" width="2" height="1" fill="#FF76A5" />
      <rect x="14" y="12" width="2" height="1" fill="#FF76A5" />
      <rect x="9" y="12" width="1" height="1" fill="#000" />
      <rect x="10" y="12" width="1" height="1" fill="#000" />
      <g className="purr-note-1">
        <rect x="24" y="4" width="2" height="2" fill="#06B6D4" />
        <rect x="25" y="3" width="1" height="3" fill="#06B6D4" />
      </g>
      <g className="purr-heart">
        <rect x="2" y="3" width="3" height="2" fill="#EC4899" />
        <rect x="3" y="5" width="1" height="1" fill="#EC4899" />
      </g>
    </g>
  ),
  reading: (color: string) => (
    <g className="cat-body">
      <rect x="7" y="6" width="2" height="2" fill={color} />
      <rect x="15" y="6" width="2" height="2" fill={color} />
      <rect x="5" y="8" width="18" height="8" fill={color} />
      <rect x="2" y="11" width="6" height="5" fill="#E5E7EB" />
      <rect x="3" y="12" width="4" height="1" fill="#4B5563" />
      <rect x="3" y="14" width="3" height="1" fill="#4B5563" />
      <g className="glasses">
        <rect x="7" y="10" width="3" height="2" fill="none" stroke="#000" strokeWidth="1" />
        <rect x="12" y="10" width="3" height="2" fill="none" stroke="#000" strokeWidth="1" />
      </g>
    </g>
  ),
  running: (color: string) => (
    <g className="cat-running">
      <g className="running-dust">
        <rect x="27" y="14" width="3" height="2" fill="#9CA3AF" />
        <rect x="30" y="13" width="2" height="1" fill="#D1D5DB" />
        <rect x="25" y="16" width="2" height="1" fill="#9CA3AF" />
      </g>
      <g className="running-tail">
        <rect x="23" y="9" width="6" height="2" fill={color} />
        <rect x="28" y="8" width="2" height="2" fill={color} />
      </g>
      <rect x="4" y="6" width="3" height="2" fill={color} />
      <rect x="11" y="6" width="3" height="2" fill={color} />
      <rect x="3" y="8" width="13" height="2" fill={color} />
      <rect x="3" y="9" width="16" height="2" fill={color} />
      <rect x="2" y="10" width="19" height="2" fill={color} />
      <rect x="2" y="11" width="21" height="3" fill={color} />
      <rect x="3" y="14" width="19" height="2" fill={color} />
      <rect x="5" y="10" width="3" height="1" fill="#000" />
      <rect x="12" y="10" width="3" height="1" fill="#000" />
      <rect x="8" y="13" width="2" height="1" fill="#000" />
      <g className="running-paw-fl">
        <rect x="4" y="15" width="3" height="2" fill="#fff" />
      </g>
      <g className="running-paw-fr">
        <rect x="8" y="15" width="3" height="2" fill="#fff" />
      </g>
      <g className="running-paw-bl">
        <rect x="17" y="15" width="3" height="2" fill="#fff" />
      </g>
      <g className="running-paw-br">
        <rect x="21" y="15" width="3" height="2" fill="#fff" />
      </g>
    </g>
  ),
  scratching: (color: string) => (
    <g className="cat-body">
      <rect x="6" y="7" width="2" height="2" fill={color} />
      <rect x="14" y="7" width="2" height="2" fill={color} />
      <rect x="5" y="9" width="18" height="7" fill={color} />
      <rect x="1" y="6" width="3" height="11" fill="#A87343" />
      <rect x="1" y="9" width="3" height="1" fill="#D4A373" />
      <rect x="1" y="13" width="3" height="1" fill="#D4A373" />
      <g className="scratch-paw-1">
        <rect x="3" y="8" width="3" height="2" fill="#fff" />
      </g>
      <g className="scratch-paw-2">
        <rect x="3" y="12" width="3" height="2" fill="#fff" />
      </g>
      <g className="scratch-spark">
        <rect x="4" y="7" width="1" height="1" fill="#FBBF24" />
        <rect x="4" y="14" width="1" height="1" fill="#FBBF24" />
      </g>
    </g>
  ),
  sleeping: (color: string) => (
    <g className="cat-body">
      <rect x="4" y="9" width="20" height="7" fill={color} />
      <rect x="6" y="8" width="15" height="1" fill={color} />
      <rect x="5" y="16" width="18" height="1" fill={color} />
      <rect x="6" y="8" width="2" height="1" fill={color} />
      <rect x="12" y="8" width="2" height="1" fill={color} />
      <rect x="7" y="12" width="3" height="1" fill="#000" />
      <rect x="13" y="12" width="3" height="1" fill="#000" />
      <rect x="19" y="13" width="5" height="2" fill={color} />
      <g className="cat-zzz">
        <text x="23" y="8" fontSize="6" fontFamily="monospace" fontWeight="bold" fill="#A78BFA">
          Z
        </text>
        <text x="27" y="5" fontSize="4" fontFamily="monospace" fontWeight="bold" fill="#A78BFA">
          z
        </text>
      </g>
    </g>
  ),
  sleepy: (color: string) => (
    <g className="cat-sleepy">
      <rect x="22" y="13" width="4" height="2" fill={color} />
      <rect x="25" y="12" width="2" height="2" fill={color} />
      <rect x="4" y="8" width="2" height="2" fill={color} />
      <rect x="12" y="8" width="2" height="2" fill={color} />
      <rect x="3" y="9" width="19" height="7" fill={color} />
      <rect x="4" y="16" width="17" height="1" fill={color} />
      <rect x="5" y="10" width="3" height="1" fill="#000" />
      <rect x="12" y="10" width="3" height="1" fill="#000" />
      <g className="sleepy-tear">
        <rect x="4" y="11" width="1" height="2" fill="#38BDF8" />
      </g>
      <g className="yawn-mouth">
        <rect x="8" y="11" width="4" height="4" fill="#000" />
        <rect x="9" y="13" width="2" height="2" fill="#F43F5E" />
      </g>
      <g className="yawn-bubble">
        <circle cx="16" cy="7" r="1.5" fill="#A855F7" opacity="0.6" />
        <circle cx="19" cy="4" r="2.5" fill="#A855F7" opacity="0.75" />
      </g>
    </g>
  ),
  space: (color: string) => (
    <g className="cat-space">
      <rect x="5" y="6" width="2" height="2" fill={color} />
      <rect x="13" y="6" width="2" height="2" fill={color} />
      <rect x="4" y="8" width="16" height="8" fill={color} />
      <rect x="3" y="14" width="3" height="2" fill="#E2E8F0" />
      <rect x="16" y="14" width="3" height="2" fill="#E2E8F0" />
      <g className="space-helmet">
        <circle cx="10" cy="9" r="6.5" fill="rgba(56, 189, 248, 0.2)" stroke="#94A3B8" strokeWidth="1.2" />
        <path d="M6,6 Q10,4 14,6" fill="none" stroke="#fff" strokeWidth="0.8" opacity="0.8" />
      </g>
      <rect x="7" y="9" width="2" height="2" fill="#000" />
      <rect x="12" y="9" width="2" height="2" fill="#000" />
      <rect x="7" y="9" width="1" height="1" fill="#fff" />
      <rect x="12" y="9" width="1" height="1" fill="#fff" />
      <path d="M20,12 Q24,16 28,11 T34,14" fill="none" stroke="#64748B" strokeWidth="1" className="space-tether" />
      <g className="space-planet">
        <circle cx="28" cy="4" r="2" fill="#F59E0B" />
        <ellipse cx="28" cy="4" rx="4" ry="1" fill="none" stroke="#FDE047" strokeWidth="0.6" />
      </g>
    </g>
  ),
  stretching: (color: string) => (
    <g className="cat-stretch">
      <g className="cat-tail-stretch">
        <rect x="23" y="2" width="2" height="8" fill={color} />
        <rect x="24" y="1" width="3" height="3" fill={color} />
      </g>
      <rect x="5" y="11" width="2" height="2" fill={color} />
      <rect x="11" y="11" width="2" height="2" fill={color} />
      <rect x="4" y="12" width="9" height="4" fill={color} />
      <rect x="12" y="9" width="12" height="7" fill={color} />
      <rect x="1" y="15" width="4" height="2" fill={color} />
      <rect x="1" y="15" width="2" height="1" fill="#FF76A5" />
      <rect x="5" y="13" width="2" height="1" fill="#000" />
      <rect x="9" y="13" width="2" height="1" fill="#000" />
    </g>
  ),
  success: (color: string) => (
    <g className="cat-body">
      <g className="cat-tail">
        <rect x="24" y="5" width="2" height="6" fill={color} />
        <rect x="23" y="3" width="3" height="3" fill={color} />
      </g>
      <rect x="5" y="5" width="2" height="2" fill={color} />
      <rect x="13" y="5" width="2" height="2" fill={color} />
      <rect x="4" y="6" width="4" height="2" fill={color} />
      <rect x="12" y="6" width="4" height="2" fill={color} />
      <rect x="3" y="7" width="14" height="2" fill={color} />
      <rect x="3" y="8" width="18" height="2" fill={color} />
      <rect x="2" y="9" width="21" height="2" fill={color} />
      <rect x="2" y="10" width="22" height="2" fill={color} />
      <rect x="2" y="11" width="23" height="3" fill={color} />
      <rect x="3" y="14" width="21" height="2" fill={color} />
      <rect x="4" y="10" width="1" height="1" fill="#000" />
      <rect x="5" y="9" width="2" height="1" fill="#000" />
      <rect x="7" y="10" width="1" height="1" fill="#000" />
      <rect x="12" y="10" width="1" height="1" fill="#000" />
      <rect x="13" y="9" width="2" height="1" fill="#000" />
      <rect x="15" y="10" width="1" height="1" fill="#000" />
      <rect x="4" y="12" width="2" height="1" fill="#FF76A5" />
      <rect x="14" y="12" width="2" height="1" fill="#FF76A5" />
      <rect x="9" y="12" width="2" height="1" fill="#000" />
    </g>
  ),
  sweeping: (color: string) => (
    <g className="cat-body">
      <rect x="7" y="6" width="2" height="2" fill={color} />
      <rect x="14" y="6" width="2" height="2" fill={color} />
      <rect x="5" y="8" width="16" height="8" fill={color} />
      <g className="broom">
        <rect x="3" y="6" width="1" height="8" fill="#B45309" />
        <rect x="1" y="14" width="4" height="3" fill="#FDE047" />
      </g>
      <rect x="6" y="16" width="1" height="1" fill="#9CA3AF" />
      <rect x="8" y="15" width="1" height="1" fill="#9CA3AF" />
    </g>
  ),
  thinking: (color: string) => (
    <g className="cat-body">
      <g className="cat-tail">
        <rect x="24" y="8" width="2" height="4" fill={color} />
        <rect x="25" y="6" width="3" height="3" fill={color} />
      </g>
      <rect x="5" y="6" width="2" height="2" fill={color} />
      <rect x="13" y="6" width="2" height="2" fill={color} />
      <rect x="4" y="7" width="4" height="2" fill={color} />
      <rect x="12" y="7" width="4" height="2" fill={color} />
      <rect x="3" y="8" width="14" height="2" fill={color} />
      <rect x="3" y="9" width="17" height="2" fill={color} />
      <rect x="2" y="10" width="21" height="2" fill={color} />
      <rect x="2" y="11" width="22" height="2" fill={color} />
      <rect x="2" y="12" width="23" height="3" fill={color} />
      <rect x="3" y="15" width="21" height="2" fill={color} />
      <rect x="5" y="10" width="2" height="2" fill="#000" />
      <rect x="13" y="10" width="2" height="2" fill="#000" />
      <g className="cat-sparkle">
        <rect x="18" y="2" width="3" height="3" fill="#FFD700" />
        <rect x="19" y="1" width="1" height="5" fill="#FFD700" />
        <rect x="17" y="3" width="5" height="1" fill="#FFD700" />
      </g>
    </g>
  ),
  umbrella: (color: string) => (
    <g className="cat-umbrella">
      <g className="umbrella-item">
        <path d="M4,7 Q14,1 24,7 Z" fill="#10B981" />
        <rect x="3" y="7" width="22" height="1" fill="#059669" />
        <line x1="14" y1="7" x2="14" y2="14" stroke="#92400E" strokeWidth="1.5" />
        <path d="M14,14 Q14,16 12,16" fill="none" stroke="#92400E" strokeWidth="1.2" />
      </g>
      <rect x="7" y="9" width="2" height="2" fill={color} />
      <rect x="15" y="9" width="2" height="2" fill={color} />
      <rect x="6" y="11" width="14" height="6" fill={color} />
      <rect x="8" y="12" width="2" height="2" fill="#000" />
      <rect x="14" y="12" width="2" height="2" fill="#000" />
      <rect x="8" y="12" width="1" height="1" fill="#fff" />
      <rect x="14" y="12" width="1" height="1" fill="#fff" />
      <rect x="12" y="13" width="3" height="2" fill="#fff" />
      <g className="rain-drops">
        <rect x="2" y="4" width="1" height="2" fill="#60A5FA" />
        <rect x="26" y="5" width="1" height="2" fill="#60A5FA" />
        <rect x="1" y="12" width="1" height="2" fill="#60A5FA" />
        <rect x="28" y="11" width="1" height="2" fill="#60A5FA" />
      </g>
    </g>
  ),
  working: (color: string) => (
    <g className="cat-body">
      <g className="cat-tail">
        <rect x="24" y="7" width="2" height="5" fill={color} />
        <rect x="25" y="5" width="3" height="3" fill={color} />
      </g>
      <rect x="5" y="6" width="2" height="2" fill={color} />
      <rect x="13" y="6" width="2" height="2" fill={color} />
      <rect x="4" y="7" width="4" height="2" fill={color} />
      <rect x="12" y="7" width="4" height="2" fill={color} />
      <rect x="3" y="8" width="14" height="2" fill={color} />
      <rect x="3" y="9" width="18" height="2" fill={color} />
      <rect x="2" y="10" width="21" height="2" fill={color} />
      <rect x="2" y="11" width="22" height="2" fill={color} />
      <rect x="2" y="12" width="23" height="3" fill={color} />
      <rect x="3" y="15" width="21" height="2" fill={color} />
      <rect x="5" y="11" width="2" height="2" fill="#000" />
      <rect x="13" y="11" width="2" height="2" fill="#000" />

      <g className="keyboard">
        <rect x="3" y="16" width="10" height="2" fill="#333" />
        <rect x="4" y="16" width="2" height="1" fill="#666" />
        <rect x="7" y="16" width="2" height="1" fill="#666" />
        <rect x="10" y="16" width="2" height="1" fill="#666" />
      </g>
      <g className="paw-l">
        <rect x="4" y="14" width="2" height="2" fill="#fff" />
        <rect x="4" y="15" width="2" height="1" fill={color} />
      </g>
      <g className="paw-r">
        <rect x="9" y="14" width="2" height="2" fill="#fff" />
        <rect x="9" y="15" width="2" height="1" fill={color} />
      </g>
    </g>
  ),
  workout: (color: string) => (
    <g className="cat-workout">
      <rect x="5" y="6" width="2" height="2" fill={color} />
      <rect x="13" y="6" width="2" height="2" fill={color} />
      <rect x="4" y="7" width="12" height="2" fill="#EF4444" />
      <rect x="4" y="7" width="12" height="1" fill="#fff" opacity="0.6" />
      <rect x="3" y="9" width="16" height="8" fill={color} />
      <rect x="5" y="11" width="2" height="1" fill="#000" />
      <rect x="11" y="11" width="2" height="1" fill="#000" />
      <rect x="14" y="9" width="1" height="2" fill="#38BDF8" className="sweat-drop" />
      <g className="dumbbell-l">
        <rect x="1" y="9" width="2" height="4" fill="#334155" />
        <rect x="3" y="10" width="2" height="2" fill="#64748B" />
        <rect x="4" y="10" width="2" height="2" fill="#fff" />
      </g>
      <g className="dumbbell-r">
        <rect x="17" y="9" width="2" height="2" fill="#64748B" />
        <rect x="19" y="9" width="2" height="4" fill="#334155" />
        <rect x="16" y="10" width="2" height="2" fill="#fff" />
      </g>
    </g>
  ),
}
