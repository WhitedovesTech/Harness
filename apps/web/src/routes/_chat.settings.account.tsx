import { createFileRoute } from "@tanstack/react-router";
import { AccountSettings } from "../account/AccountSettings";

export const Route = createFileRoute("/_chat/settings/account")({ component: AccountSettings });
