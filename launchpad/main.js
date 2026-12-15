// Рендер FLP + дзвіночок сповіщень (аналог Work Zone Notifications, дані з Worker /notifications)
sap.ui.define(["sap/m/Popover", "sap/m/NotificationList", "sap/m/NotificationListItem"], (Popover, List, Item) => {
  sap.ushell.Container.createRendererInternal("fiori2").then(r => {
    r.placeAt("content");
    sap.ushell.Container.getServiceAsync("LaunchPage").then(lp => lp.getGroups().then(gs => // прибрати демо-групу пісочниці
      lp.hideGroups(gs.filter(g => lp.getGroupTitle(g) === "Sample Applications").map(g => lp.getGroupId(g)))));
    const list = new List(), pop = new Popover({ title: "Notifications", placement: "Bottom", content: list, contentWidth: "24rem" });
    const load = () => fetch("/notifications").then(x => x.json()).then(ns => {
      list.destroyItems();
      ns.forEach(n => list.addItem(new Item({ title: n.title, description: n.text, datetime: new Date(n.ts).toLocaleString(), showCloseButton: false })));
    });
    sap.ushell.Container.getRenderer("fiori2").addHeaderEndItem("sap.ushell.ui.shell.ShellHeadItem", { id: "kpiBell", icon: "sap-icon://bell", tooltip: "Notifications", press: e => { load(); pop.openBy(e.getSource()); } }, true, false);
    fetch("/me").then(x => x.json()).then(me => pop.setTitle(`Notifications · ${me.email}`));
    load(); setInterval(load, 15000);
  });
});
