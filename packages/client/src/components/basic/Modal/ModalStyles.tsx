import { animated } from "@react-spring/web";
import { IoClose } from "react-icons/io5";
import { squircle } from "Theme/squircle";
import styled from "styled-components";
import { SCROLLBAR_SIZE } from "Theme/constants";
import { ThemeColor } from "Theme/theme";
import { space5, space6 } from "Theme/theme-space-shortcut";

interface ModalWrap {
  $lowerZIndex: boolean;
}
export const StyledModalWrap = styled.div<ModalWrap>`
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  overflow: hidden;
  position: fixed;
  bottom: 0;
  left: 0;
  right: 0;
  top: 0;
  /* the ladder is the theme's own — see the note on zIndex there. Read from it
     rather than written here, because what has to stay under a dialog is
     decided in the files that draw those things and not in this one */
  z-index: ${({ theme, $lowerZIndex }) =>
    $lowerZIndex ? theme.zIndex.modalLower : theme.zIndex.modal};
`;
export const StyledBackground = styled(animated.div)`
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  top: 0;
  background-color: ${({ theme }) => theme.color["modalBg"]};
  backdrop-filter: blur(2px) saturate(0.9);
`;

interface Card {
  width: "full" | "fat" | "normal" | "auto" | number;
  $fullHeight: boolean;
  $maxWidth?: number;
  $noBorder?: boolean;
  $narrowGutter?: boolean;
}
const getWidth = (width: "full" | "fat" | "normal" | "auto" | number) => {
  if (typeof width === "number") {
    return `${width / 10}rem`;
  } else {
    switch (width) {
      case "full":
        return "calc(100vw - 4rem)";
      case "normal":
        return "50rem";
      case "fat":
        return "100rem";
      case "auto":
        return "auto";
    }
  }
};
// a narrow gutter is as wide on the sides as above and below the card
export const StyledCard = styled(animated.div)<Card>`
  position: relative;
  width: ${({ theme, width, $narrowGutter }) =>
    $narrowGutter && width === "full"
      ? `calc(100vw - 2 * ${theme.space[4]})`
      : getWidth(width)};
  max-width: ${({ theme, $maxWidth, $narrowGutter }) =>
    $maxWidth
      ? `${$maxWidth / 10}rem`
      : `calc(100vw - ${$narrowGutter ? `2 * ${theme.space[4]}` : "4rem"})`};
  height: ${({ $fullHeight }) => ($fullHeight ? "100%" : "")};
  display: flex;
  flex-direction: column;
  margin: ${({ theme, $narrowGutter }) =>
    `0 ${$narrowGutter ? theme.space[4] : theme.space[8]}`};
  max-height: ${({ theme, $narrowGutter }) =>
    `calc(100vh - 2 * ${$narrowGutter ? theme.space[4] : theme.space[16]})`};
  z-index: 155;
  background-color: ${({ theme }) => theme.color["gray"][100]};
  color: ${({ theme }) => theme.color["black"]};
  ${({ theme }) => squircle(theme.borderRadius["lg"])}
  border: ${({ theme, $noBorder }) =>
    $noBorder ? "none" : `${theme.borderWidth["default"]} solid ${theme.color["modalBorder"]}`};
  box-shadow: ${({ theme, $noBorder }) => ($noBorder ? theme.boxShadow["high"] : "")};
`;

interface StyledCardHeader {
  $color?: keyof ThemeColor;
}
export const StyledCardHeader = styled.header<StyledCardHeader>`
  position: relative;
  display: flex;
  justify-content: flex-start;
  align-items: center;
  flex-shrink: 0;
  gap: 0.5rem;
  padding: ${space5};
  background-color: ${({ theme, $color }) => ($color ? theme.color[$color] : "transparent")};
  ${({ theme }) => squircle(theme.borderRadius["lg"], "top")}

  border-bottom-style: solid;
  border-bottom-width: ${({ theme }) => theme.borderWidth["default"]};
  border-bottom-color: ${({ theme }) => theme.color["gray"][400]};
  min-height: ${({ theme }) => theme.space[12]};
`;
export const StyledCardIcon = styled.div<{ $color?: keyof ThemeColor }>`
  display: flex;
  flex-shrink: 0;
  font-size: ${({ theme }) => theme.fontSize["lg"]};
  margin-right: 0.2rem;
  margin-bottom: 0.1rem;
  /* the icon labels the dialog rather than carrying its own meaning, so it stays
     quieter than the title unless a caller asks for an accent */
  color: ${({ theme, $color }) => ($color ? theme.color[$color] : theme.color["gray"][600])};
`;
interface StyledCardTitle {
  $boldTitle?: boolean;
  $hasClose?: boolean;
}
export const StyledCardTitle = styled.h2<StyledCardTitle>`
  white-space: nowrap;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  /* the close icon is absolutely positioned over the header's right edge */
  padding-right: ${({ theme, $hasClose }) => ($hasClose ? theme.space[8] : 0)};
  font-weight: ${({ theme, $boldTitle }) =>
    $boldTitle ? theme.fontWeight["bold"] : theme.fontWeight["medium"]};
  font-size: ${({ theme }) => theme.fontSize["lg"]};
`;
export const StyledCardContent = styled.div`
  display: flex;
`;
interface StyledCardBody {
  $column?: boolean;
  $enableScroll: boolean;
  centered?: boolean;
  $noPadding?: boolean;
}
export const StyledCardBody = styled.section<StyledCardBody>`
  position: relative;
  display: flex;
  height: 100%;
  flex-direction: ${({ $column }) => ($column ? "column" : "row")};
  align-items: ${({ centered }) => (centered ? "center" : "")};
  justify-content: ${({ centered }) => (centered ? "center" : "")};
  padding: ${({ $noPadding }) => ($noPadding ? "0" : `${space6} ${space5}`)};
  overflow: ${({ $enableScroll }) => ($enableScroll ? "auto" : "initial")};
  font-size: ${({ theme }) => theme.fontSize["sm"]};
`;
// holds the scrolling body plus its edge fades, which must sit outside the
// scroller to stay put while the rows move under them
export const StyledCardBodyFrame = styled.div`
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
`;
interface StyledScrollEdge {
  $edge: "top" | "bottom";
}
export const StyledScrollEdge = styled.div<StyledScrollEdge>`
  /* The strip is exactly the body's vertical padding, so at rest it lies over
     empty space and shows nothing; a row only fades once it scrolls into it.
     It shades from the card's background at the edge to transparent inwards,
     and stops short of the scrollbar so the thumb stays sharp. */
  position: absolute;
  left: 0;
  right: ${SCROLLBAR_SIZE}px;
  ${({ $edge }) => $edge}: 0;
  z-index: 1;
  height: ${space6};
  pointer-events: none;
  background: linear-gradient(
    to ${({ $edge }) => ($edge === "top" ? "bottom" : "top")},
    ${({ theme }) => theme.color["gray"][100]},
    transparent
  );
`;
interface StyledFooter {
  $spaceBetween?: boolean;
}
export const StyledFooter = styled.div<StyledFooter>`
  border-top-style: solid;
  border-top-width: ${({ theme }) => theme.borderWidth["default"]};
  border-top-color: ${({ theme }) => theme.color["gray"][400]};
  align-items: center;

  display: flex;
  flex-shrink: 0;
  justify-content: ${({ $spaceBetween }) => ($spaceBetween ? "space-between" : "flex-end")};
  padding: ${space5};
  --button-group-gap: 0.75rem;
`;

export const StyledFooterNote = styled.div`
  /* The footer is justify-content: flex-end; the auto margin is what claims the
     free space and pins the note to the left edge. Its gap from the buttons has
     to be padding, since a second margin-right would cancel the auto. */
  margin-right: auto;
  padding-right: ${({ theme }) => theme.space[4]};
  align-self: center;
  text-align: left;
  color: ${({ theme }) => theme.color["gray"][500]};
  font-size: 1.1rem;
`;

interface StyledModalInputForm {
  $alignLeft: boolean;
}
export const StyledModalInputForm = styled.div<StyledModalInputForm>`
  display: grid;
  grid-template-columns: ${({ $alignLeft }) => ($alignLeft ? "auto 1fr" : "auto auto")};
  grid-row-gap: 0.5rem;
  grid-column-gap: 0.5rem;
  width: 100%;
`;
export const StyledModalInputLabel = styled.p`
  display: grid;
  justify-content: flex-end;
  align-items: center;
  white-space: nowrap;
  font-size: ${({ theme }) => theme.fontSize["sm"]};
`;
interface StyledModalInputWrap {
  width?: number;
}
export const StyledModalInputWrap = styled.div<StyledModalInputWrap>`
  width: ${({ width }) => (width ? `${width / 10}rem` : "auto")};
  display: grid;
  position: relative;
`;

export const StyledCloseIconWrap = styled.span`
  position: absolute;
  top: 0.7rem;
  right: 0.6rem;
  height: 2.6rem;
  width: 2.6rem;
  padding: 0.3rem;
  cursor: pointer;
  border-radius: 5rem;
  transition: 0.3s;

  &:hover {
    background-color: ${({ theme }) => theme.color.closeBtnBackground};
  }
`;
export const StyledIoClose = styled(IoClose)`
  color: ${({ theme }) => theme.color["gray"][500]};
`;
