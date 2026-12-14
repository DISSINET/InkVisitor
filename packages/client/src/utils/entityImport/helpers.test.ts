import { settleInBatches } from "./helpers";

describe("settleInBatches", () => {
  it("runs at most the limit at once, and a failed call stops none of the others", async () => {
    let running = 0;
    let most = 0;
    const call = async (item: number) => {
      running++;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve));
      running--;
      if (item === 2) {
        throw new Error("TEST failed");
      }
      return item * 10;
    };

    const results = await settleInBatches([1, 2, 3, 4, 5], 2, call);

    expect(results).toEqual([10, undefined, 30, 40, 50]);
    expect(most).toBe(2);
  });
});
