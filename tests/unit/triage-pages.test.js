import { triagePages } from "../../src/modules/project/jobs/handlers/triage-document.js";

function pages(count) {
  return Array.from({ length: count }, (_, index) => ({
    pageNumber: index + 1,
    text: `page ${index + 1}`,
  }));
}

describe("triagePages", () => {
  test("keeps a short document whole", () => {
    expect(triagePages(pages(6)).map((page) => page.pageNumber)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  test("sends the first 4 pages and the last 2", () => {
    expect(triagePages(pages(12)).map((page) => page.pageNumber)).toEqual([1, 2, 3, 4, 11, 12]);
  });
});
