sap.ui.define(["sap/ui/core/mvc/Controller"], C => C.extend("suppliers.view.Supplier", {
  onInit() { this.getOwnerComponent().getRouter().getRoute("supplier").attachPatternMatched(e => this.getView().bindElement(`/Suppliers(${e.getParameter("arguments").id})`), this); },
  back() { this.getOwnerComponent().getRouter().navTo("list"); }
}));
