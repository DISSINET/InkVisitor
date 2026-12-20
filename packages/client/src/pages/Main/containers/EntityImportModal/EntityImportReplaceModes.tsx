import { Button, IconWithTooltip } from "components";
import { AttributeButtonGroup } from "components/advanced";
import React from "react";
import { IcoInfo, IcoUndo } from "Theme/icons";
import { ButtonSize } from "types";
import { ListMode, REPLACE_CATEGORIES, ReplaceCategory } from "utils/entityImport";
import {
  StyledHint,
  StyledModeName,
  StyledModesExample,
  StyledReplaceMode,
  StyledReplaceModes,
  StyledReplaceModesLabel,
} from "./EntityImportModalStyles";

// each list by its name, one of and many of
export const REPLACE_NAMES: Record<ReplaceCategory, [string, string]> = {
  relations: ["relation", "relations"],
  props: ["metaprop", "metaprops"],
  references: ["reference", "references"],
  labels: ["alt label", "alt labels"],
  notes: ["note", "notes"],
};

const MODES: ListMode[] = ["append", "update", "replace"];

// the modes each list offers, by what they do to it; alt labels and notes
// have no type or resource to update by
const MODE_HINTS: Record<ReplaceCategory, Partial<Record<ListMode, string>>> = {
  relations: {
    append: "adds the JSON's relations; every stored one stays",
    update: "the JSON's relations take the place of stored ones of the same type; other types stay",
    replace:
      "only the JSON's relations stay; stored ones it leaves out are unlinked, except synonyms",
  },
  props: {
    append: "adds the JSON's metaprops; every stored one stays",
    update: "the JSON's metaprops take the place of stored ones of the same type; other types stay",
    replace: "only the JSON's metaprops stay; stored ones it leaves out go",
  },
  references: {
    append: "adds the JSON's references; every stored one stays",
    update:
      "the JSON's references take the place of stored ones to the same resource; other resources stay",
    replace: "only the JSON's references stay; stored ones it leaves out go",
  },
  labels: {
    append: "adds the JSON's alt labels; every stored one stays",
    replace: "only the JSON's alt labels stay; the main label stays too",
  },
  notes: {
    append: "adds the JSON's notes; every stored one stays",
    replace: "only the JSON's notes stay",
  },
};

// one stored list under each mode
const MODES_EXAMPLE = (
  <StyledModesExample>
    <p>{"Stored metaprops: color = red, size = big. The JSON gives color = blue."}</p>
    {[
      ["append", "color = red, size = big, color = blue"],
      ["update", "color = blue, size = big"],
      ["replace", "color = blue"],
    ].map(([mode, result]) => (
      <p key={mode}>
        <StyledModeName>{mode}</StyledModeName>
        {`: ${result}`}
      </p>
    ))}
    <p>
      {
        "A list the JSON leaves out stays as stored; replace empties a list the JSON gives as []. Import lists what goes before it writes."
      }
    </p>
  </StyledModesExample>
);

// metaprops; metaprops and notes; relations, metaprops and notes
const listed = (categories: ReplaceCategory[]) => {
  const names = categories.map((category) => REPLACE_NAMES[category][1]);
  const last = names.pop();
  return names.length ? `${names.join(", ")} and ${last}` : last;
};

interface EntityImportReplaceModes {
  label: string;
  modeOf: (category: ReplaceCategory) => ListMode;
  onChange: (category: ReplaceCategory, mode: ListMode) => void;
  // for one entity: the lists it sets apart from the batch, each with a way back
  ownCategories?: ReplaceCategory[];
  onFollowBatch?: (category: ReplaceCategory) => void;
}

/**
 * The mode of each list an append can update or replace, with a line on what
 * the modes in use do.
 */
export const EntityImportReplaceModes: React.FC<EntityImportReplaceModes> = ({
  label,
  modeOf,
  onChange,
  ownCategories = [],
  onFollowBatch,
}) => {
  const inMode = (mode: ListMode) =>
    REPLACE_CATEGORIES.filter((category) => modeOf(category) === mode);
  const updated = inMode("update");
  const replaced = inMode("replace");
  const updateKeys = [
    ...new Set(updated.map((category) => (category === "references" ? "resource" : "type"))),
  ].join(" or ");
  const effects = [
    updated.length
      ? `Update: the JSON's ${listed(updated)} take the place of stored ones of the same ${updateKeys}.`
      : "",
    replaced.length ? `Replace: stored ${listed(replaced)} the JSON leaves out go.` : "",
  ].filter(Boolean);

  return (
    <>
      <StyledReplaceModes>
        <StyledReplaceModesLabel>
          {label}
          <IconWithTooltip
            icon={<IcoInfo />}
            color="greyer"
            tooltipLabel="What each mode does to a stored list"
            tooltipContent={MODES_EXAMPLE}
          />
        </StyledReplaceModesLabel>
        {REPLACE_CATEGORIES.map((category) => (
          <StyledReplaceMode key={category}>
            {REPLACE_NAMES[category][1]}
            <AttributeButtonGroup
              noMargin
              options={MODES.filter((mode) => MODE_HINTS[category][mode]).map((mode) => ({
                longValue: mode,
                shortValue: mode,
                selected: modeOf(category) === mode,
                onClick: () => onChange(category, mode),
                tooltipLabel: MODE_HINTS[category][mode],
              }))}
            />
            {onFollowBatch && ownCategories.includes(category) && (
              <Button
                icon={<IcoUndo />}
                inverted
                noBorder
                size={ButtonSize.Small}
                tooltipLabel="set for this entity; back to the batch's choice"
                onClick={() => onFollowBatch(category)}
              />
            )}
          </StyledReplaceMode>
        ))}
      </StyledReplaceModes>
      {effects.length > 0 && <StyledHint>{effects.join(" ")}</StyledHint>}
    </>
  );
};
