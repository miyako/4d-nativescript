// 4D Server invokes this database method instead of the client-side On Startup
// method. It uses the same boot routine as the single-user verification.
LOG EVENT("ReferenceServer onServerStartup reached")
boot
