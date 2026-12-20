import { useState, type DragEvent } from "react";
import { DropzoneArea } from "#affectui/dropzone-clean";

/** 点击使用宿主选择器，拖入的浏览器 File 交给调用方校验和暂存。 */
export function FileDropZone({
  id,
  label,
  badges,
  description,
  releaseLabel,
  fileName,
  disabled = false,
  onChoose,
  onFiles,
  "aria-describedby": describedBy,
  "aria-invalid": invalid,
}: {
  id?: string;
  label: string;
  badges?: readonly [string, string];
  description?: string;
  releaseLabel?: string;
  fileName?: string;
  disabled?: boolean;
  onChoose: () => void;
  onFiles: (files: File[]) => void;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}) {
  const [dragging, setDragging] = useState(false);
  const dragOver = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (disabled || !Array.from(event.dataTransfer.types).includes("Files"))
      return;
    event.dataTransfer.dropEffect = "copy";
    setDragging(true);
  };
  return (
    <DropzoneArea
      id={id}
      label={label}
      badges={badges}
      hint={description}
      releaseLabel={releaseLabel}
      fileName={fileName}
      aria-describedby={describedBy}
      aria-invalid={invalid}
      disabled={disabled}
      dragging={dragging && !disabled}
      onClick={onChoose}
      onDragEnter={dragOver}
      onDragOver={dragOver}
      onDragLeave={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setDragging(false);
        if (disabled) return;
        const files = Array.from(event.dataTransfer.files);
        if (files.length) onFiles(files);
      }}
    />
  );
}
