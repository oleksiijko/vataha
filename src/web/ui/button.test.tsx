import { expect, mock, test } from "bun:test";
import type { MouseEvent, ReactElement } from "react";
import { Button, type ButtonProps } from "./button";

for (const { name, isTrusted, defaultPrevented, focuses } of [
  { name: "browser clicks", isTrusted: true, defaultPrevented: false, focuses: true },
  { name: "programmatic clicks", isTrusted: false, defaultPrevented: false, focuses: false },
  { name: "cancelled clicks", isTrusted: true, defaultPrevented: true, focuses: false },
]) {
  test(`Button preserves focus ownership for ${name}`, () => {
    const focus = mock(() => {});
    const event = {
      isTrusted,
      defaultPrevented,
      currentTarget: { focus },
    } as unknown as MouseEvent<HTMLButtonElement>;
    const onClick = mock((received: MouseEvent<HTMLButtonElement>) => {
      expect(received).toBe(event);
      // Dialogs must see the opener focused before their handler changes the UI.
      expect(focus).toHaveBeenCalledTimes(focuses ? 1 : 0);
    });
    const button = Button({ onClick }) as ReactElement<ButtonProps>;
    button.props.onClick?.(event);
    expect(onClick).toHaveBeenCalledTimes(1);
    if (focuses) expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });
}
