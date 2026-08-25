import { it } from "vitest";
import { semanticallyRelated, charTrigramSimilarity } from "@/domain/semantic-relatedness";
it("dbg", () => {
  console.log("FAM:", semanticallyRelated("Fair enough, that's a good point", "Exactly, totally agree"));
  console.log("TRI:", charTrigramSimilarity("Second-guessing yourself constantly sounds completely draining.", "I keep second-guessing every decision I make at work lately."));
});
