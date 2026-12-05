import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { useAutosave } from "./use-autosave";

function editor(persist: (name: string) => Promise<void>) {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return () =>
    renderHook(() => useAutosave<string>("same-identity", "Initial", persist), {
      wrapper,
    });
}

it("leaves older edits ahead of edits made after reopening the same editor", async () => {
  let finishFirstWrite!: () => void;
  const firstWrite = new Promise<void>((resolve) => {
    finishFirstWrite = resolve;
  });
  const persist = vi
    .fn<(name: string) => Promise<void>>()
    .mockResolvedValue(undefined)
    .mockImplementationOnce(() => firstWrite);
  const open = editor(persist);
  const first = open();
  act(() => first.result.current.save("First"));
  await waitFor(() => expect(persist).toHaveBeenCalledExactlyOnceWith("First"));
  act(() => first.result.current.save("Last edit before leaving", 10_000));
  first.unmount();

  const reopened = open();
  act(() => reopened.result.current.save("New edit"));
  expect(persist).toHaveBeenCalledTimes(1);
  await act(async () => finishFirstWrite());
  await waitFor(() =>
    expect(persist.mock.calls).toEqual([
      ["First"],
      ["Last edit before leaving"],
      ["New edit"],
    ]),
  );
});

it("discards the failed request when the draft is restored to the saved value", async () => {
  const failure = new Error("Save failed");
  const persist = vi
    .fn<(name: string) => Promise<void>>()
    .mockRejectedValueOnce(failure);
  const opened = editor(persist)();
  act(() => opened.result.current.save("Abandoned edit"));
  await waitFor(() => expect(opened.result.current.error).toBe(failure));
  act(() => opened.result.current.save("Initial"));
  await waitFor(() => expect(opened.result.current.error).toBeUndefined());
  act(() => opened.result.current.retry());
  expect(persist).toHaveBeenCalledExactlyOnceWith("Abandoned edit");
});
