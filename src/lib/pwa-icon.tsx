import { ImageResponse } from "next/og";

const BACKGROUND = "#09090B";
const CARD = "#11131A";
const BORDER = "rgba(255,255,255,0.08)";
const ACCENT = "#DC2626";
const TEXT = "#FFFFFF";
const MUTED = "rgba(255,255,255,0.52)";

export function createPwaIconResponse(size: number) {
  const radius = Math.round(size * 0.22);
  const inset = Math.round(size * 0.12);
  const innerRadius = Math.round(size * 0.18);
  const titleSize = Math.round(size * 0.26);
  const subtitleSize = Math.round(size * 0.08);

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: `radial-gradient(circle at 20% 18%, rgba(220,38,38,0.24), transparent 34%), radial-gradient(circle at 82% 80%, rgba(59,130,246,0.18), transparent 32%), ${BACKGROUND}`,
          color: TEXT,
          fontFamily: "system-ui, sans-serif",
        }}
      >
        <div
          style={{
            width: size - inset * 2,
            height: size - inset * 2,
            borderRadius: radius,
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            padding: Math.round(size * 0.1),
            background: `linear-gradient(180deg, rgba(255,255,255,0.04), rgba(255,255,255,0.015)), ${CARD}`,
            border: `1px solid ${BORDER}`,
            boxShadow: "0 20px 60px rgba(0,0,0,0.45)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div
              style={{
                width: Math.round(size * 0.12),
                height: Math.round(size * 0.12),
                borderRadius: 9999,
                background: ACCENT,
                boxShadow: "0 0 28px rgba(220,38,38,0.55)",
              }}
            />
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: Math.round(size * 0.02),
                color: MUTED,
                fontSize: subtitleSize,
                letterSpacing: subtitleSize * 0.18,
                textTransform: "uppercase",
              }}
            >
              Motion
            </div>
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: Math.round(size * 0.03),
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: Math.round(size * 0.04),
              }}
            >
              <div
                style={{
                  width: Math.round(size * 0.34),
                  height: Math.round(size * 0.34),
                  borderRadius: innerRadius,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  background: "linear-gradient(180deg, rgba(220,38,38,0.22), rgba(220,38,38,0.08))",
                  border: `1px solid rgba(220,38,38,0.35)`,
                  color: TEXT,
                  fontWeight: 800,
                  fontSize: titleSize,
                  letterSpacing: -titleSize * 0.06,
                }}
              >
                A
              </div>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  lineHeight: 1,
                }}
              >
                <span
                  style={{
                    fontSize: Math.round(size * 0.12),
                    fontWeight: 700,
                    letterSpacing: -size * 0.005,
                  }}
                >
                  Amaru
                </span>
                <span
                  style={{
                    fontSize: Math.round(size * 0.12),
                    fontWeight: 400,
                    color: MUTED,
                    letterSpacing: -size * 0.004,
                  }}
                >
                  Motion
                </span>
              </div>
            </div>
          </div>

          <div
            style={{
              display: "flex",
              gap: Math.round(size * 0.025),
              alignItems: "center",
            }}
          >
            {[0.84, 0.58, 0.72].map((opacity, index) => (
              <div
                key={`line-${index}`}
                style={{
                  height: Math.round(size * 0.035),
                  width: index === 0 ? Math.round(size * 0.22) : Math.round(size * 0.15),
                  borderRadius: 9999,
                  background: `rgba(255,255,255,${opacity})`,
                }}
              />
            ))}
          </div>
        </div>
      </div>
    ),
    {
      width: size,
      height: size,
    }
  );
}
