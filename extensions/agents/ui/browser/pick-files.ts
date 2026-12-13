const toBase64 = async (file: File) => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

type SelectedFile = { name: string; size: number; data: () => Promise<string> };

export function pickFiles(multiple: boolean) {
  return new Promise<SelectedFile[]>((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = multiple;
    input.addEventListener("cancel", () => resolve([]), { once: true });
    input.addEventListener(
      "change",
      () =>
        resolve(
          Array.from(input.files ?? [], (file) => ({
            name: file.name,
            size: file.size,
            data: () => toBase64(file),
          })),
        ),
      { once: true },
    );
    input.click();
  });
}
