import React from "react";
import { CustomScrollbar, EntityEnums, EntityTag } from "dissinet.ddb.client";

// CustomScrollbar is a native `overflow: auto` box as tall as its parent, so
// every demo sits in a fixed-height wrapper and gets content well past that
// size, otherwise there is nothing to scroll and the track never appears.

const mkEntity = (id: string, cls: string, label: string, status = "1"): any => ({
  id,
  class: cls,
  status,
  data: {},
  labels: [label],
  detail: "",
  language: "eng",
  notes: [],
  props: [],
  references: [],
});

const territoryNames = [
  "Council of Trent",
  "Diocese of Bologna",
  "Diet of Worms",
  "Peace of Augsburg",
  "Diocese of Trento",
  "Kingdom of Bohemia",
  "Duchy of Milan",
  "Republic of Venice",
  "Papal States",
  "Electorate of Saxony",
];

export const Default = () => (
  <div style={{ height: 220 }}>
    <CustomScrollbar id="preview-territories">
      <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: "4px 8px" }}>
        {territoryNames.map((name, i) => (
          <EntityTag
            key={name}
            entity={mkEntity(`t-${i}`, EntityEnums.Class.Territory, name)}
            fullWidth
          />
        ))}
      </div>
    </CustomScrollbar>
  </div>
);

// Content wider than the box scrolls sideways; contentWidth fixes the box's
// own width instead of filling the parent.
export const HorizontalOverflow = () => (
  <div style={{ height: 80 }}>
    <CustomScrollbar id="preview-actants" contentWidth={420}>
      <div style={{ display: "flex", gap: 6, padding: "4px 8px", width: 900 }}>
        {territoryNames.map((name, i) => (
          <EntityTag key={name} entity={mkEntity(`a-${i}`, EntityEnums.Class.Concept, name)} />
        ))}
      </div>
    </CustomScrollbar>
  </div>
);
