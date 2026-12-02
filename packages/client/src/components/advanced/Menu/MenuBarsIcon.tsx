import React from "react";
import { StyledMenuBars } from "./MenuStyles";

interface MenuBarsIcon {
  open: boolean;
  size?: number;
}
export const MenuBarsIcon: React.FC<MenuBarsIcon> = ({ open, size = 14 }) => (
  <StyledMenuBars
    $open={open}
    width={size}
    height={size}
    viewBox="0 0 14 14"
    fill="currentColor"
    aria-hidden
  >
    <rect x="0" y="2" width="14" height="2" rx="1" />
    <rect x="0" y="6" width="14" height="2" rx="1" />
    <rect x="0" y="10" width="14" height="2" rx="1" />
  </StyledMenuBars>
);
