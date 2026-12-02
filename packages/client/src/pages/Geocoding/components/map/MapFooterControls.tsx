import { Button, Input } from "components";
import React from "react";
import { GeocodingLocation } from "../../hooks/useGeocodingLocations";
import {
  StyledManualEntry,
  StyledManualRefusal,
  StyledMapFooter,
  StyledMapHint,
} from "./MapControlsStyles";

/**
 * Naming the act of setting a coordinate and performing it without a mouse.
 *
 * The sentence naming the act and the fields that perform it are one strip:
 * clicking is a mouse gesture and the pair of fields is the same act without
 * one, so a reader who cannot click finds the alternative where the instruction
 * they cannot follow is written.
 */
interface MapFooterControls {
  selected: GeocodingLocation | undefined;
  /** With nothing selected, a coordinate typed here starts a new Location. */
  canPlaceNew: boolean;
  /** Leaves nothing selected. */
  onDeselect: () => void;
  manual: { lat: string; lon: string };
  onManualChange: React.Dispatch<React.SetStateAction<{ lat: string; lon: string }>>;
  /** Why the coordinate typed was not taken, shown beside the fields; empty for none. */
  refusal?: string;
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
}

export const MapFooterControls: React.FC<MapFooterControls> = ({
  selected,
  canPlaceNew,
  onDeselect,
  manual,
  onManualChange,
  refusal,
  onSubmit,
}) => (
  <StyledMapFooter>
    <StyledMapHint>
      {selected
        ? `click the map to set a coordinate for ${selected.entity.labels[0]}, or`
        : canPlaceNew
          ? "click the map to start a new location, or select one, or"
          : "select a location to begin"}
    </StyledMapHint>
    {selected || canPlaceNew ? (
      <StyledManualEntry onSubmit={onSubmit}>
        <Input
          value={manual.lat}
          onChangeFn={(value) => onManualChange((m) => ({ ...m, lat: value }))}
          placeholder="latitude"
          changeOnType
          width={90}
        />
        <Input
          value={manual.lon}
          onChangeFn={(value) => onManualChange((m) => ({ ...m, lon: value }))}
          placeholder="longitude"
          changeOnType
          width={90}
        />
        <Button label="set" color="primary" onClick={() => undefined} />
      </StyledManualEntry>
    ) : null}
    {(selected || canPlaceNew) && refusal ? (
      <StyledManualRefusal role="alert">{refusal}</StyledManualRefusal>
    ) : null}
    {selected ? (
      <Button
        label="deselect"
        color="greyer"
        inverted
        tooltipLabel="select nothing, so that a click on the map starts a new location instead"
        onClick={onDeselect}
      />
    ) : null}
  </StyledMapFooter>
);
