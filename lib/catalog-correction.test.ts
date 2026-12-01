import { describe, expect, it } from "vitest"
import { catalogCorrection } from "@/lib/core/catalogCorrection"

describe("catalogCorrection", () => {
  it("offers a fuller author name (Genome: Ridley → Matt Ridley)", () => {
    expect(
      catalogCorrection({ title: "Genome", authors: ["Ridley"] }, { title: "Genome", authors: ["Matt Ridley"] }),
    ).toEqual({ authors: ["Matt Ridley"] })
  })

  it("offers an English title but never a Greek author over a Latin one (Odyssey)", () => {
    expect(
      catalogCorrection({ title: "Ὀδύσσεια", authors: ["Homer"] }, { title: "The Odyssey", authors: ["Ὅμηρος"] }),
    ).toEqual({ title: "The Odyssey" })
  })

  it("ignores case, accents, punctuation and an added subtitle", () => {
    expect(
      catalogCorrection(
        { title: "Genome", authors: ["matt ridley"] },
        { title: "Genome: The Autobiography of a Species", authors: ["Matt Ridley"] },
      ),
    ).toBeNull()
  })

  it("never offers authors for comics", () => {
    expect(
      catalogCorrection({ title: "Saga", authors: ["Brian K. Vaughan", "Fiona Staples"] }, { title: "Saga", authors: ["Brian K. Vaughan"] }, { isComic: true }),
    ).toBeNull()
  })
})
