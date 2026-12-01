import { AutoPlacement, BasePlacement, VariationPlacement } from "@popperjs/core";
import { EntityEnums } from "@inkvisitor/shared/enums";
import { ThemeColor } from "Theme/theme";
import { Tooltip } from "components";
import React, { KeyboardEvent, MouseEventHandler, ReactElement, useState } from "react";
import { ButtonShape, ButtonSize } from "types";
import { useButtonDefaults } from "./ButtonDefaults";
import { StyledButton, StyledButtonLabel } from "./ButtonStyles";

interface ButtonProps {
  size?: ButtonSize;
  tooltipLabel?: string;
  tooltipContent?: ReactElement[] | ReactElement;
  label?: string;
  /** The button's accessible name, for an icon-only button whose tooltip is not one. */
  ariaLabel?: string;
  icon?: React.ReactNode | EntityEnums.Operator;
  iconRight?: React.ReactNode | EntityEnums.Operator;
  noIconMargin?: boolean;
  noBackground?: boolean;
  /** Drops the noBackground hover tint, for buttons whose container already
   * reacts to hover on its own. */
  noHoverBackground?: boolean;
  inverted?: boolean;
  noBorder?: boolean;
  /** Renders the label at the regular weight rather than the default bold, e.g.
   * for the unselected options of a group whose selected one is marked by its
   * weight. Left unset, a surrounding ButtonDefaultsProvider decides. */
  textRegular?: boolean;
  disabled?: boolean;
  /** Keeps the default cursor for buttons that react to hover rather than to a click. */
  noPointer?: boolean;
  color?: keyof ThemeColor;
  /** Overrides only the text/icon color, leaving background and border to other props. */
  textColor?: keyof ThemeColor;
  /** Overrides only the border color, leaving text and background to other props. */
  borderColor?: keyof ThemeColor;
  onClick?: MouseEventHandler<HTMLElement>;
  fullWidth?: boolean;
  // to control the height from parent
  fullHeight?: boolean;
  tooltipPosition?: AutoPlacement | BasePlacement | VariationPlacement;
  /** Portal root for the tooltip, for buttons rendered outside #page-content. */
  tooltipPortalId?: string;
  hideTooltipOnClick?: boolean;
  dataTestId?: string;
  noPadding?: boolean;
  shape?: ButtonShape;
  /** Keeps the noBackground hover tint applied while a control the button owns
   * (e.g. a dropdown) is open, so it stays lit even when not directly hovered. */
  active?: boolean;
}

const roundIconShape = (shape: ButtonShape): ButtonShape => {
  if (shape === "square") {
    return "circle";
  }
  if (
    shape.startsWith("rounded-") &&
    !shape.startsWith("rounded-left-") &&
    !shape.startsWith("rounded-right-")
  ) {
    return "rounded-full";
  }
  return shape;
};

export const Button: React.FC<ButtonProps> = ({
  size: sizeProp,
  shape: shapeProp,
  tooltipLabel,
  tooltipContent,
  label = "",
  ariaLabel,
  icon,
  iconRight,
  noIconMargin = false,
  inverted = false,
  noBorder = false,
  noBackground = false,
  noHoverBackground = false,
  textRegular: textRegularProp,
  disabled = false,
  noPointer = false,
  color = "primary",
  textColor,
  borderColor,
  onClick = () => {
    // do nothing
  },
  fullWidth = false,
  fullHeight = false,
  tooltipPosition = "bottom",
  tooltipPortalId,
  hideTooltipOnClick = false,
  dataTestId,
  noPadding = false,
  active = false,
}) => {
  const [referenceElement, setReferenceElement] = useState<HTMLButtonElement | null>(null);
  const [showTooltip, setShowTooltip] = useState(false);

  const hasLabel = label.length > 0;
  const defaults = useButtonDefaults();
  const size = sizeProp ?? (hasLabel ? defaults.size : undefined) ?? ButtonSize.Small;
  const baseShape = shapeProp ?? (hasLabel ? defaults.shape : undefined) ?? "rounded-sm";
  // an icon-only button drawn with no fill and no border shows a shape only
  // through its hover tint, which reads as a circle; sharp and one-sided shapes
  // belong to button groups and keep their edges
  const shape =
    !hasLabel && icon !== undefined && noBackground && noBorder && !noHoverBackground
      ? roundIconShape(baseShape)
      : baseShape;
  const textRegular = textRegularProp ?? defaults.textRegular ?? false;

  return (
    <>
      <StyledButton
        ref={setReferenceElement}
        aria-label={ariaLabel}
        onClick={(e) => {
          e.stopPropagation();
          if (!disabled) {
            hideTooltipOnClick && setShowTooltip(false);
            onClick(e);
            setShowTooltip(false);
          }
        }}
        $size={size}
        $iconButton={icon !== undefined && label?.length === 0}
        $hasLabel={hasLabel}
        $color={color}
        $textColor={textColor}
        $borderColor={borderColor}
        $inverted={inverted}
        $textRegular={textRegular}
        $noBorder={noBorder}
        $noBackground={noBackground}
        $noHoverBackground={noHoverBackground}
        $fullWidth={fullWidth}
        $fullHeight={fullHeight}
        $disabled={disabled}
        $noPointer={noPointer}
        $active={active}
        onMouseEnter={() => setShowTooltip(true)}
        onMouseLeave={() => setShowTooltip(false)}
        onKeyPress={(e: KeyboardEvent<HTMLButtonElement>) => e.preventDefault()}
        data-testid={dataTestId}
        $noPadding={noPadding}
        $shape={shape}
      >
        {icon}
        {label && (
          <StyledButtonLabel $hasIcon={!!icon} $noIconMargin={noIconMargin} data-label={label}>
            {label}
          </StyledButtonLabel>
        )}
        {iconRight}
      </StyledButton>

      {(tooltipLabel || tooltipContent) && (
        <Tooltip
          label={tooltipLabel}
          content={tooltipContent}
          visible={showTooltip}
          referenceElement={referenceElement}
          position={tooltipPosition}
          portalId={tooltipPortalId}
        />
      )}
    </>
  );
};
