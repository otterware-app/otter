import { useRouter } from "expo-router";
import { Linking } from "react-native";

import { mailFailure } from "./mail-actions.tsx";
import { mailtoFields } from "./mailto.ts";

export function useEmailLinks(account: string) {
  const router = useRouter();
  return async (href: string) => {
    try {
      if (/^mailto:/i.test(href)) {
        router.push({ pathname: "/compose", params: { account, ...mailtoFields(href) } });
      } else if (/^(https?:\/\/|tel:|sms:)/i.test(href)) {
        await Linking.openURL(href);
      }
    } catch (error) {
      mailFailure(error);
    }
  };
}
