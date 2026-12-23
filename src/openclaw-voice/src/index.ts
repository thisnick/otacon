import { definePluginEntry, type OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { jsonResult } from "openclaw/plugin-sdk/tool-results";
import { parseConfig } from "./config.js";
import { realtimeSdk } from "./realtime.js";
import { registerOtaconVoice } from "./register.js";

export default definePluginEntry({
  id: "otacon-voice",
  name: "Otacon Voice",
  description: "Phone calls through otacon phones and Twilio numbers, run by a realtime voice model.",
  configSchema: {
    parse(value: unknown) {
      const { config, errors } = parseConfig(value);
      if (!config) throw new Error(errors.join("; "));
      return value;
    },
  },
  register(api: OpenClawPluginApi) {
    registerOtaconVoice(api, { jsonResult, sdk: realtimeSdk });
  },
});
