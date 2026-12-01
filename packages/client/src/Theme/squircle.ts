import { css } from "styled-components";

/* Squircle corners where the browser draws them (corner-shape), and a plain
   rounded corner elsewhere. A squircle curves less than a circle of the same
   radius, so it takes the larger radius to read as rounded. */
export const squircle = (fallbackRadius: string, squircleRadius: string) => css`
  border-radius: ${fallbackRadius};
  @supports (corner-shape: squircle) {
    border-radius: ${squircleRadius};
    corner-shape: squircle;
  }
`;
