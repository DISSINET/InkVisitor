import React, { ReactNode } from "react";
import { StyledLink, StyledWrap } from "./ToastStyles";

interface ToastWithLink {
  children: ReactNode;
  linkText: string;
  onLinkClick: () => void;
}

const ToastWithLink: React.FC<ToastWithLink> = ({
  children,
  linkText,
  onLinkClick,
}) => {
  return (
    <StyledWrap>
      <div>{children}</div>
      <StyledLink
        href={`#`}
        onClick={(e) => {
          // the url hash holds the open territory, statement and detail tabs,
          // so following "#" would read back as all of them closed
          e.preventDefault();
          onLinkClick();
        }}
      >
        {linkText}
      </StyledLink>
    </StyledWrap>
  );
};

export default ToastWithLink;
