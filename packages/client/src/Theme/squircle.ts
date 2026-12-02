import { css } from "styled-components";
import theme from "Theme/theme";

/* A squircle curves less than a circle of the same radius: it reads about as large as a
   circle of 0.65 times its radius. */
const CIRCLE_PER_SQUIRCLE = 0.65;

const remTokens = Object.values(theme.borderRadius)
  .filter((value) => value.endsWith("rem"))
  .map((value) => parseFloat(value))
  .sort((a, b) => a - b);

/* The border-radius token nearest to the circle that looks as large as this squircle.
   A tie goes to the smaller token, and the radius must be in rem. */
const fallbackRadius = (squircleRadius: string) => {
  const target = parseFloat(squircleRadius) * CIRCLE_PER_SQUIRCLE;
  const nearest = remTokens.reduce((best, token) =>
    Math.abs(token - target) < Math.abs(best - target) - 1e-9 ? token : best,
  );
  return `${nearest}rem`;
};

/* Squircle corners where the browser draws them (corner-shape), and elsewhere a plain
   rounded corner of about the same apparent size. "top" rounds only the top corners,
   for a header that has to follow its card's outline. */
export const squircle = (radius: string, corners: "all" | "top" = "all") => {
  const fallback = fallbackRadius(radius);
  return corners === "all"
    ? css`
        border-radius: ${fallback};
        @supports (corner-shape: squircle) {
          border-radius: ${radius};
          corner-shape: squircle;
        }
      `
    : css`
        border-top-left-radius: ${fallback};
        border-top-right-radius: ${fallback};
        @supports (corner-shape: squircle) {
          border-top-left-radius: ${radius};
          border-top-right-radius: ${radius};
          corner-shape: squircle;
        }
      `;
};
