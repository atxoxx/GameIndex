import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import ImageLightbox from "./ImageLightbox";

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));
vi.mock("../useDeferredVisibleInterval", () => ({
  useDeferredVisibleInterval: vi.fn(),
}));

const images = Array.from(
  { length: 12 },
  (_, index) => `https://images.example.com/screenshot-${index}.png`,
);

function thumbnailSources(): Array<string | null> {
  return Array.from(document.querySelectorAll(".image-lightbox__thumb img")).map((image) =>
    image.getAttribute("src"),
  );
}

beforeEach(() => {
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

describe("ImageLightbox thumbnail decoding", () => {
  it("decodes a narrow neighbor window while keeping the active full-resolution image", () => {
    const props = {
      images,
      isOpen: true,
      onClose: vi.fn(),
      onSelectIndex: vi.fn(),
    };
    const view = render(<ImageLightbox {...props} currentIndex={5} />);

    expect(document.querySelectorAll(".image-lightbox__thumb")).toHaveLength(12);
    expect(thumbnailSources()).toEqual(images.slice(3, 8));
    expect(document.querySelector(".image-lightbox__image")).toHaveAttribute("src", images[5]);

    view.rerender(<ImageLightbox {...props} currentIndex={11} />);

    expect(document.querySelectorAll(".image-lightbox__thumb")).toHaveLength(12);
    expect(thumbnailSources()).toEqual(images.slice(9));
    expect(document.querySelector(".image-lightbox__image")).toHaveAttribute("src", images[11]);

    view.rerender(<ImageLightbox {...props} currentIndex={0} />);

    expect(thumbnailSources()).toEqual(images.slice(0, 3));
    expect(document.querySelector(".image-lightbox__image")).toHaveAttribute("src", images[0]);
  });
});
