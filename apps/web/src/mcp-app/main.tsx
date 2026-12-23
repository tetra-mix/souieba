import { SettingsApp } from "../settings/SettingsApp.tsx";
import { mount } from "./mount.tsx";

mount("souieba-settings", (transport) => <SettingsApp transport={transport} />);
