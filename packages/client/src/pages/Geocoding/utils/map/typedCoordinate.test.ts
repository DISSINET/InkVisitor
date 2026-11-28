import { describe, expect, it } from "vitest";
import { readTypedCoordinate } from "./typedCoordinate";

/**
 * A typed coordinate is taken only as two numbers on the earth, and each refusal
 * says which of those it failed.
 */

const BOTH = { refused: "Type both a latitude and a longitude." };
const NUMBERS = {
  refused: "Latitude and longitude are decimal numbers, such as 44.87 and 10.06.",
};
const RANGES = { refused: "Latitude runs from -90 to 90 and longitude from -180 to 180." };

describe("readTypedCoordinate", () => {
  it("takes two decimal numbers on the earth, up to its edges", () => {
    expect(readTypedCoordinate("44.87", "10.06")).toEqual({ lat: 44.87, lon: 10.06 });
    expect(readTypedCoordinate(" -90 ", "180")).toEqual({ lat: -90, lon: 180 });
  });

  it("asks for both fields when one is empty or only spaces, though Number('') is 0", () => {
    expect(readTypedCoordinate("", "10.06")).toEqual(BOTH);
    expect(readTypedCoordinate("44.87", "   ")).toEqual(BOTH);
  });

  it("says they are decimal numbers when one is not, a decimal comma included", () => {
    expect(readTypedCoordinate("44,87", "10.06")).toEqual(NUMBERS);
    expect(readTypedCoordinate("44.87", "east")).toEqual(NUMBERS);
    expect(readTypedCoordinate("Infinity", "10")).toEqual(NUMBERS);
  });

  it("gives the ranges when a position is off the earth", () => {
    expect(readTypedCoordinate("90.5", "10")).toEqual(RANGES);
    expect(readTypedCoordinate("10", "-180.01")).toEqual(RANGES);
  });
});
