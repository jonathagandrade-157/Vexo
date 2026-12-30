import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          alignItems: "center",
          background: "#7c3aed",
          borderRadius: 36,
          color: "white",
          display: "flex",
          fontFamily: "sans-serif",
          fontSize: 58,
          fontWeight: 700,
          height: "100%",
          justifyContent: "center",
          letterSpacing: -2,
          width: "100%",
        }}
      >
        OS
      </div>
    ),
    size,
  );
}
