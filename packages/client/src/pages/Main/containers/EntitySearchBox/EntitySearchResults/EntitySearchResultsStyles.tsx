import { animated } from "@react-spring/web";
import styled from "styled-components";

export const StyledRowButton = styled.div`
  display: none;
`;
export const StyledRow = styled.div`
  display: grid;
  height: 2.5rem;

  /* the row is wider than the tag, so the hover sits on the tag itself */
  .tag:hover ${StyledRowButton}, .tag:focus-within ${StyledRowButton} {
    display: flex;
  }
`;
export const StyledResultsAnimatedWrap = styled(animated.div)`
  overflow: hidden;
`;
