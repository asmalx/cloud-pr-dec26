sap.ui.define(["sap/ui/core/mvc/Controller"], C => C.extend("suppliers.view.List", {
  open(e) { this.getOwnerComponent().getRouter().navTo("supplier", { id: e.getParameter("listItem").getBindingContext().getProperty("SupplierID") }); }
}));
