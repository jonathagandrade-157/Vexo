import { ImageResponse } from "next/og";

export const size = { width: 512, height: 512 };
export const contentType = "image/png";

export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          alignItems: "center",
          background: "#7c3aed",
          color: "white",
          display: "flex",
          fontFamily: "sans-serif",
          fontSize: 164,
          fontWeight: 700,
          height: "100%",
          justifyContent: "center",
          letterSpacing: -7,
          width: "100%",
        }}
      >
        OS
      </div>
    ),
    size,
  );
}
