import { toast } from "@otter/ui/components/toast";

export async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch {
    toast.error("Couldn't copy it.");
  }
}
