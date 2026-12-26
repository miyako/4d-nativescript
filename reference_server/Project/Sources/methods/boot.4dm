// Boot the disposable reference server. On an empty database it seeds the
// deterministic fixtures before the web server is started.
#DECLARE()

If (ds.Employees.all().length = 0)
    seed
End if

WEB SET OPTION(Web port ID; 28080)
WEB START SERVER
