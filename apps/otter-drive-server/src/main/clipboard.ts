import { toast } from "@/ui/toast";

export async function copy(value: string, message: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(message);
  } catch {
    toast.error("Could not copy to the clipboard");
  }
}
