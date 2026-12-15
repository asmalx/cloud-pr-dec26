sap.ui.define(["sap/ui/core/UIComponent", "sap/ui/model/json/JSONModel"], (C, JSONModel) => C.extend("helloworld.Component", {
  metadata: { manifest: "json" },
  init() {
    C.prototype.init.apply(this, arguments);
    const base = new URL(sap.ui.require.toUrl("helloworld") + "/", location.href); // /t/{tenant}/apps/helloworld/ у SaaS-режимі
    if (/^\/t\//.test(base.pathname)) fetch(new URL("../../api/info", base)).then(r => r.json()).then(d => this.setModel(new JSONModel(d), "tenant"));
  }
}));
