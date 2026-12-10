import { createCn } from "cn/config";

/**
 * Joins class names and resolves Tailwind conflicts. Import it from here, never from the
 * "cn" package directly: the stock merger does not know Vataha's type scale and would
 * treat `text-ui` as a colour, dropping it (or `text-muted-foreground`) when both appear.
 */
export const cn = createCn({
  extend: {
    classGroups: {
      "font-size": [
        { text: ["label", "meta", "ui", "body", "title-sm", "title", "display", "mono"] },
      ],
      shadow: [{ shadow: ["popover", "dialog"] }],
    },
  },
});
