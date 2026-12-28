// src/components/ProGate.jsx
// Production-grade Lock Gate for Drabyashree Pro Features
// Wraps premium features and strictly omits locked children from DOM until Pro is verified.

import React from 'react';
import { Lock, Crown, ChevronRight, Zap, ArrowUpRight } from 'lucide-react';
import { useSubscription } from '../context/SubscriptionContext';

export default function ProGate({
  children,
  featureName = 'Pro Analytical Feature',
  description = 'This feature requires an active Drabyashree Pro monthly pass.',
  requiredPlan = '1m',
  compact = false,
  showPreview = true,
  variant = 'default', // 'default' | 'spotlight'
  badgeText = null,
  heroIcon = null,
  bullets = [],
  ctaLabel = 'Unlock',
  showCtaLockIcon = false,
  secondaryLabel = null,
  secondaryPlan = '3m',
}) {
  const { isPro, openSubscriptionModal } = useSubscription();

  // If user is an active Pro member, render the content cleanly
  if (isPro) {
    return (
      <div style={{ position: 'relative' }}>
        {children}
      </div>
    );
  }

  // Spotlight Dark-Emerald Card Variant (Broker Dominance & Technical Edge lock cards)
  if (variant === 'spotlight') {
    const HeroIconComp = heroIcon || Crown;
    return (
      <div
        data-pro-locked="true"
        data-pro-feature={featureName}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '22px 10px',
          minHeight: 380,
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: 440,
            background: 'linear-gradient(180deg, #0D1720 0%, #09111A 100%)',
            border: '1px solid rgba(16, 185, 129, 0.24)',
            borderRadius: 22,
            padding: '26px 22px 24px',
            boxShadow: '0 16px 40px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(16, 185, 129, 0.12)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            textAlign: 'center',
          }}
        >
          {badgeText && (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                background: 'rgba(16, 185, 129, 0.1)',
                border: '1px solid rgba(16, 185, 129, 0.28)',
                borderRadius: 999,
                padding: '5px 12px',
                color: '#34d399',
                fontSize: 11,
                fontWeight: 800,
                letterSpacing: '0.06em',
                textTransform: 'uppercase',
                marginBottom: 16,
              }}
            >
              <Crown style={{ width: 13, height: 13 }} />
              <span>{badgeText}</span>
            </div>
          )}

          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 14,
              background: 'rgba(16, 185, 129, 0.12)',
              border: '1px solid rgba(16, 185, 129, 0.28)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#10B981',
              marginBottom: 14,
            }}
          >
            <HeroIconComp style={{ width: 22, height: 22 }} />
          </div>

          <h3
            style={{
              fontSize: 20,
              fontWeight: 900,
              color: '#F8FAFC',
              margin: '0 0 8px',
              letterSpacing: '-0.02em',
            }}
          >
            {featureName}
          </h3>

          <p
            style={{
              fontSize: 13,
              color: '#94A3B8',
              margin: '0 0 20px',
              lineHeight: 1.55,
              maxWidth: 360,
            }}
          >
            {description}
          </p>

          {Array.isArray(bullets) && bullets.length > 0 && (
            <div
              style={{
                width: '100%',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                marginBottom: 22,
                textAlign: 'left',
              }}
            >
              {bullets.map((b, idx) => {
                const BulletIcon = b.icon;
                return (
                  <div
                    key={idx}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 12,
                    }}
                  >
                    <div
                      style={{
                        width: 30,
                        height: 30,
                        borderRadius: 10,
                        background: 'rgba(16, 185, 129, 0.1)',
                        border: '1px solid rgba(16, 185, 129, 0.2)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: '#10B981',
                        flexShrink: 0,
                      }}
                    >
                      {BulletIcon ? <BulletIcon style={{ width: 15, height: 15 }} /> : <Zap style={{ width: 14, height: 14 }} />}
                    </div>
                    <span style={{ fontSize: 13, color: '#CBD5E1', fontWeight: 500, lineHeight: 1.4 }}>
                      {b.text}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          <button
            type="button"
            onClick={() => openSubscriptionModal(requiredPlan, featureName)}
            style={{
              width: '100%',
              background: 'linear-gradient(90deg, #059669 0%, #10B981 100%)',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: 14,
              padding: '13px 20px',
              fontSize: 14,
              fontWeight: 800,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              boxShadow: '0 8px 24px rgba(16, 185, 129, 0.28)',
              transition: 'transform 0.12s ease, opacity 0.12s ease',
            }}
          >
            {showCtaLockIcon && <Lock style={{ width: 15, height: 15 }} />}
            <span>{ctaLabel}</span>
          </button>

          {secondaryLabel && (
            <button
              type="button"
              onClick={() => openSubscriptionModal(secondaryPlan || requiredPlan, featureName)}
              style={{
                marginTop: 14,
                background: 'transparent',
                border: 'none',
                color: '#94A3B8',
                fontSize: 12.5,
                fontWeight: 600,
                cursor: 'pointer',
                padding: '4px 8px',
              }}
            >
              {secondaryLabel}
            </button>
          )}
        </div>
      </div>
    );
  }

  // Compact Inline Pro Lock Banner (for lists, cards, buttons)
  if (compact) {
    return (
      <div
        onClick={() => openSubscriptionModal(requiredPlan, featureName)}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          background: 'linear-gradient(90deg, rgba(245, 158, 11, 0.08) 0%, rgba(217, 119, 6, 0.08) 100%)',
          border: '1px solid rgba(245, 158, 11, 0.35)',
          borderRadius: 10,
          padding: '8px 12px',
          cursor: 'pointer',
          margin: '6px 0',
          transition: 'all 0.15s ease'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{
            background: 'rgba(245, 158, 11, 0.2)',
            borderRadius: 6,
            padding: 4,
            display: 'flex',
            color: '#f59e0b'
          }}>
            <Lock style={{ width: 14, height: 14 }} />
          </div>
          <div>
            <div style={{ fontSize: 12, fontWeight: 800, color: '#f59e0b' }}>
              {featureName}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Drabyashree Pro Only · Available in 1m, 2m, 3m passes
            </div>
          </div>
        </div>

        <button
          type="button"
          style={{
            background: 'linear-gradient(90deg, #d97706, #f59e0b)',
            color: '#000',
            border: 'none',
            borderRadius: 6,
            padding: '4px 10px',
            fontSize: 12,
            fontWeight: 800,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 4
          }}
        >
          <span>Unlock</span>
          <ChevronRight style={{ width: 11, height: 11 }} />
        </button>
      </div>
    );
  }

  // Full Screen / Panel Pro Gate (strictly omits locked children from DOM)
  return (
    <div style={{ position: 'relative', width: '100%', overflow: 'hidden', borderRadius: 16 }}>
      {showPreview && (
        <div
          aria-hidden="true"
          style={{
            padding: 20,
            background: 'rgba(15, 23, 42, 0.45)',
            border: '1px solid rgba(255, 255, 255, 0.05)',
            minHeight: 320,
            display: 'grid',
            gap: 12,
            pointerEvents: 'none',
            userSelect: 'none'
          }}
        >
          <div style={{ height: 22, width: '40%', borderRadius: 6, background: 'rgba(255,255,255,0.06)' }} />
          <div style={{ height: 96, width: '100%', borderRadius: 10, background: 'rgba(255,255,255,0.04)' }} />
          <div style={{ height: 140, width: '100%', borderRadius: 10, background: 'rgba(255,255,255,0.04)' }} />
        </div>
      )}

      <div style={{
        position: showPreview ? 'absolute' : 'relative',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '30px 20px',
        background: showPreview ? 'rgba(11, 14, 20, 0.78)' : 'var(--bg-card)',
        border: '1px solid rgba(245, 158, 11, 0.3)',
        borderRadius: 16,
        textAlign: 'center',
        backdropFilter: 'blur(10px)',
        WebkitBackdropFilter: 'blur(10px)',
        minHeight: showPreview ? 'auto' : 320,
        zIndex: 5
      }}>
        <div style={{
          width: 52,
          height: 52,
          borderRadius: '50%',
          background: 'linear-gradient(135deg, rgba(245, 158, 11, 0.25) 0%, rgba(217, 119, 6, 0.15) 100%)',
          border: '1.5px solid rgba(245, 158, 11, 0.5)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#f59e0b',
          marginBottom: 14,
          boxShadow: '0 0 24px rgba(245, 158, 11, 0.25)'
        }}>
          <Lock style={{ width: 24, height: 24 }} />
        </div>

        <div style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 5,
          background: 'rgba(245, 158, 11, 0.12)',
          border: '1px solid rgba(245, 158, 11, 0.35)',
          borderRadius: 20,
          padding: '3px 10px',
          color: '#f59e0b',
          fontSize: 12,
          fontWeight: 800,
          letterSpacing: '0.04em',
          marginBottom: 8
        }}>
          <Crown style={{ width: 12, height: 12 }} />
          DRABYASHREE PRO
        </div>

        <h3 style={{
          fontSize: 18,
          fontWeight: 900,
          color: '#ffffff',
          margin: '0 0 6px',
          letterSpacing: '-0.01em'
        }}>
          {featureName}
        </h3>

        <p style={{
          fontSize: 12,
          color: 'var(--text-muted)',
          maxWidth: 420,
          margin: '0 0 16px',
          lineHeight: 1.5
        }}>
          {description}
        </p>

        <div style={{
          display: 'flex',
          gap: 6,
          alignItems: 'center',
          justifyContent: 'center',
          flexWrap: 'wrap',
          marginBottom: 16
        }}>
          {['1m (1 Month)', '2m (2 Months)', '3m (Quarterly)', '6m', '12m'].map((tf, i) => (
            <span
              key={i}
              style={{
                fontSize: 12,
                fontWeight: 700,
                color: i === 0 ? '#f59e0b' : 'var(--text-muted)',
                background: i === 0 ? 'rgba(245, 158, 11, 0.12)' : 'rgba(255, 255, 255, 0.04)',
                border: i === 0 ? '1px solid rgba(245, 158, 11, 0.35)' : '1px solid var(--border)',
                borderRadius: 6,
                padding: '2px 8px'
              }}
            >
              {tf}
            </span>
          ))}
        </div>

        <button
          type="button"
          onClick={() => openSubscriptionModal(requiredPlan, featureName)}
          style={{
            background: 'linear-gradient(90deg, #d97706 0%, #f59e0b 50%, #fbbf24 100%)',
            color: '#000',
            border: 'none',
            borderRadius: 10,
            padding: '10px 22px',
            fontSize: 13,
            fontWeight: 900,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 7,
            boxShadow: '0 6px 20px rgba(245, 158, 11, 0.35)',
            transition: 'transform 0.1s ease'
          }}
        >
          <Zap style={{ width: 15, height: 15 }} />
          <span>Unlock Drabyashree Pro</span>
          <ArrowUpRight style={{ width: 14, height: 14 }} />
        </button>
      </div>
    </div>
  );
}
