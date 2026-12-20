import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { FileDropZone } from "./file-drop-zone";

it("只在指定文件类型时展示叠页，切换外观保留同一个拖放按钮", () => {
  const props = { label: "选择文件", onChoose: vi.fn(), onFiles: vi.fn() };
  const view = render(<FileDropZone {...props} />);
  const target = screen.getByRole("button", { name: props.label });
  expect(target.querySelector(".ui-dzc__stack")).toBeNull();
  view.rerender(<FileDropZone {...props} badges={["PDF", "PNG"]} />);
  expect(target.querySelector(".ui-dzc__stack")).toHaveTextContent("PDFPNG");
  expect(target).toBe(screen.getByRole("button", { name: props.label }));
});

it("supports keyboard selection and browser File drops through independent callbacks", async () => {
  const user = userEvent.setup();
  const choose = vi.fn(),
    drop = vi.fn();
  const view = render(
    <FileDropZone
      label="选择文件"
      description="点击选择或拖入文件"
      onChoose={choose}
      onFiles={drop}
    />,
  );
  const target = screen.getByRole("button", { name: "选择文件" });
  expect(target).toHaveAccessibleDescription("点击选择或拖入文件");
  await user.tab();
  await user.keyboard("{Enter}");
  expect(choose).toHaveBeenCalledOnce();
  const file = new File(["bytes"], "file.zip");
  fireEvent.drop(target, { dataTransfer: { files: [file] } });
  expect(drop).toHaveBeenCalledWith([file]);
  expect(choose).toHaveBeenCalledOnce();
  view.rerender(
    <FileDropZone
      label="选择文件"
      description="点击选择或拖入文件"
      fileName="file.zip"
      onChoose={choose}
      onFiles={drop}
    />,
  );
  expect(target).toHaveAccessibleDescription("file.zip 点击选择或拖入文件");
});

it("ignores click and drop submissions while disabled", () => {
  const choose = vi.fn(),
    drop = vi.fn();
  render(
    <FileDropZone
      label="选择文件"
      description="点击选择或拖入文件"
      disabled
      onChoose={choose}
      onFiles={drop}
    />,
  );
  const target = screen.getByRole("button", { name: "选择文件" });
  fireEvent.dragOver(target, { dataTransfer: { types: ["Files"] } });
  expect(target).not.toHaveAttribute("data-dragging");
  fireEvent.click(target);
  fireEvent.drop(target, {
    dataTransfer: { files: [new File(["bytes"], "file.zip")] },
  });
  expect(choose).not.toHaveBeenCalled();
  expect(drop).not.toHaveBeenCalled();
});

it("only highlights file drags and resets when they leave the drop area", () => {
  const onFiles = vi.fn();
  render(
    <FileDropZone
      label="选择文件"
      description="拖入一个文件"
      releaseLabel="松开以上传"
      onChoose={vi.fn()}
      onFiles={onFiles}
    />,
  );
  const target = screen.getByRole("button", { name: "选择文件" });
  fireEvent.dragOver(target, { dataTransfer: { types: ["text/plain"] } });
  expect(target).not.toHaveAttribute("data-dragging");
  const dataTransfer = { types: ["Files"], dropEffect: "none" };
  fireEvent.dragEnter(target, { dataTransfer });
  expect(target).toHaveAttribute("data-dragging", "true");
  expect(target).toHaveAccessibleDescription("松开以上传");
  expect(dataTransfer.dropEffect).toBe("copy");
  fireEvent.dragLeave(target);
  expect(target).not.toHaveAttribute("data-dragging");
  expect(target).toHaveAccessibleDescription("拖入一个文件");
  fireEvent.drop(target, { dataTransfer: { files: [] } });
  expect(onFiles).not.toHaveBeenCalled();
});
