import { mailApi } from "../client/api.ts";
import { ALL_MAIL_LABEL_ID } from "../client/label-names.ts";
import { Spinner } from "@otter/ui-native/components/spinner";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { Linking, View } from "react-native";

import { setPlace } from "@otter/otter-mail-mobile/extension-kit/frame/navigation";

/** The conversation a Gmail message is in, in whichever of the mailboxes here has it. */
async function find(id: string, email: string | undefined) {
  const accounts = (await mailApi.listAccounts()).filter(
    (account) =>
      (account.provider ?? "gmail") === "gmail" &&
      !account.signedOut &&
      (!email || account.email.toLowerCase() === email),
  );
  for (const account of accounts) {
    const message = await mailApi.getMessage(account.id, id).catch(() => null);
    if (message) {
      const label = message.labelIds.includes("INBOX") ? "INBOX" : ALL_MAIL_LABEL_ID;
      return { account: account.id, label, thread: message.threadId };
    }
    const thread = await mailApi.getThread(account.id, id).catch(() => []);
    if (thread.length > 0) {
      const label = thread.some((entry) => entry.labelIds.includes("INBOX"))
        ? "INBOX"
        : ALL_MAIL_LABEL_ID;
      return { account: account.id, label, thread: id };
    }
  }
  return null;
}

/**
 * A Gmail message another app links (Otter Agents, from an agent's Gmail link): its conversation
 * here, or Gmail on the web when no mailbox here has it.
 */
export function OpenScreen() {
  const { message, account } = useLocalSearchParams();
  const id =
    typeof message === "string" && /^[0-9a-f]{12,16}$/i.test(message) ? message.toLowerCase() : "";
  const email = typeof account === "string" ? account.toLowerCase() : undefined;
  const router = useRouter();
  useEffect(() => {
    if (!id) {
      router.replace("/");
      return;
    }
    let active = true;
    void find(id, email)
      .catch(() => null)
      .then((found) => {
        if (!active) return;
        if (found) {
          setPlace(found.account, found.label);
          router.replace({ pathname: "/thread", params: found });
          return;
        }
        router.replace("/");
        const user = email ? `?authuser=${encodeURIComponent(email)}` : "u/0/";
        void Linking.openURL(`https://mail.google.com/mail/${user}#all/${id}`).catch(() => {});
      });
    return () => {
      active = false;
    };
  }, [id, email, router]);
  return (
    <View style={{ flex: 1, justifyContent: "center" }}>
      <Spinner />
    </View>
  );
}
