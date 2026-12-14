import { ImageResponse } from 'next/og';
import { DISCLAIMER_TEXT } from '../../../../components/ui/Disclaimer';
import { cardText } from '../../../../lib/card';
import { cardFonts } from '../../../../lib/cardFonts';
import { getPublicCall, type PublicCall } from '../../../../lib/queries/public';
import { getDb } from '../../../../lib/db/client';
import { siteHost } from '../../../../lib/site';

const C = {
  bg: '#000000', surface: '#0C0B10', surface2: '#131218', border: '#232229',
  accent: '#8B5CF6', bright: '#A78BFA', down: '#F43F5E', text: '#F5F5F7', muted: '#9B9BA4',
};

function notFound() {
  return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
}

/** Share card for X: 1200×675 PNG. Only settled public calls whose window has ended. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();
  if (!db) return notFound();
  const call = await getPublicCall(db, id);
  if (!call || call.outcome === null) return notFound();
  return new ImageResponse(<Card call={call} host={siteHost()} />, {
    width: 1200,
    height: 675,
    fonts: await cardFonts(),
    headers: { 'cache-control': 'public, max-age=3600, s-maxage=86400' },
  });
}

function Triangle({ up, size, color }: { up: boolean; size: number; color: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24">
      <path d={up ? 'M12 3 L22 20 L2 20 Z' : 'M2 4 L22 4 L12 21 Z'} fill={color} />
    </svg>
  );
}

function ResultMark({ outcome }: { outcome: PublicCall['outcome'] }) {
  if (outcome === 'WIN') {
    return (
      <svg width="46" height="46" viewBox="0 0 24 24">
        <rect x="1" y="1" width="22" height="22" rx="6" fill={C.accent} />
        <path d="M6.5 12.5 L10.5 16.5 L17.5 8" stroke="#ffffff" strokeWidth="2.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (outcome === 'LOSS') {
    return (
      <svg width="46" height="46" viewBox="0 0 24 24">
        <rect x="1" y="1" width="22" height="22" rx="6" fill={C.down} />
        <path d="M8 8 L16 16 M16 8 L8 16" stroke="#ffffff" strokeWidth="2.6" fill="none" strokeLinecap="round" />
      </svg>
    );
  }
  return null;
}

function Card({ call, host }: { call: PublicCall; host: string }) {
  const t = cardText(call);
  const up = call.direction === 'UP';
  const dirColor = up ? C.bright : C.down;
  const resultColor = call.outcome === 'WIN' ? C.bright : call.outcome === 'LOSS' ? C.down : C.muted;
  return (
    <div
      style={{
        width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
        padding: '56px 64px', fontFamily: 'Inter', color: C.text,
        backgroundColor: C.bg,
        backgroundImage: `radial-gradient(circle at 85% 0%, rgba(139,92,246,0.12), rgba(0,0,0,0) 55%)`,
      }}
    >
      {/* Top: brand and market */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <div style={{ display: 'flex', width: 48, height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: C.surface2, border: `2px solid ${C.accent}` }}>
            <svg width="26" height="26" viewBox="0 0 24 24">
              <path d="M4 16.5 12 7.5l8 9" fill="none" stroke={C.bright} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div style={{ display: 'flex', fontSize: 32, fontWeight: 800, letterSpacing: -0.5 }}>
            <span>Dex</span><span style={{ color: C.bright }}>Up</span>
          </div>
        </div>
        <div style={{ display: 'flex', fontSize: 22, color: C.muted }}>{t.header}</div>
      </div>

      {/* Middle: the call and the result */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 26 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 22, fontSize: 64, fontWeight: 800, letterSpacing: -1.5 }}>
          <span>{t.market}</span>
          <span style={{ color: C.border }}>·</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, color: dirColor }}>
            <Triangle up={up} size={50} color={dirColor} />
            <span>{call.direction}</span>
          </div>
          <span style={{ color: C.border }}>·</span>
          <div
            style={{
              display: 'flex', padding: '4px 22px', borderRadius: 18, fontSize: 56, color: '#ffffff',
              backgroundColor: call.grade === 'B' ? 'transparent' : C.accent,
              border: `3px solid ${call.grade === 'A+' ? C.bright : C.accent}`,
              boxShadow: call.grade === 'A+' ? '0 0 36px rgba(139,92,246,0.75)' : 'none',
            }}
          >
            {call.grade}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 20, fontSize: 46, fontWeight: 700 }}>
          <span style={{ color: C.muted, fontWeight: 400 }}>Entry</span>
          <span>{t.entry}</span>
          <svg width="44" height="44" viewBox="0 0 24 24">
            <path d="M3 12 H19 M13 6 L19 12 L13 18" stroke={C.muted} strokeWidth="2.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span style={{ color: resultColor }}>{t.outcome}</span>
          <ResultMark outcome={call.outcome} />
          {t.pnl ? <span style={{ marginLeft: 12, fontSize: 28, fontWeight: 400, color: C.muted }}>{t.pnl}</span> : null}
        </div>
      </div>

      {/* Bottom: time, link, disclaimer */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 26 }}>
          <span style={{ color: C.muted }}>{t.time}</span>
          <span style={{ color: C.bright, fontWeight: 700 }}>{`${host}/results/${call.id}`}</span>
        </div>
        <div style={{ display: 'flex', height: 2, backgroundColor: C.border }} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 19, color: C.muted }}>
          <span>{DISCLAIMER_TEXT}</span>
          <span style={{ fontSize: 16 }}>{t.affiliation}</span>
        </div>
      </div>
    </div>
  );
}
