// Deterministic seed for the DISPOSABLE reference server. Never run against
// production or a shared database.
#DECLARE() -> $result : Object

var $employee : Entity
var $department : Entity
var $user : Entity

If (ds.Employees.all().length > 0)
    $result := New object("ok"; True; "skipped"; True)
    $0 := $result
End if

$department := ds.Departments.new()
$department.name := "Sales"
$department.save()
$department := ds.Departments.new()
$department.name := "Support"
$department.save()

$employee := ds.Employees.new()
$employee.name := "Ada Lovelace"
$employee.email := "ada@example.test"
$employee.active := True
$employee.departmentID := "dept-sales"
$employee.save()
$employee := ds.Employees.new()
$employee.name := "Grace Hopper"
$employee.email := "grace@example.test"
$employee.active := True
$employee.departmentID := "dept-support"
$employee.save()
$employee := ds.Employees.new()
$employee.name := "Lin Zhou"
$employee.email := "lin@example.test"
$employee.active := False
$employee.departmentID := "dept-sales"
$employee.save()

// Disposable test accounts. Clear both flags and replace this seed before any
// shared, network-accessible or production deployment.
$user := ds.Users.new()
$user.username := "admin"
$user.passwordHash := Generate password hash("4d-test-admin-2026")
$user.role := "admin"
$user.active := True
$user.save()
$user := ds.Users.new()
$user.username := "staff"
$user.passwordHash := Generate password hash("4d-test-staff-2026")
$user.role := "staff"
$user.active := True
$user.save()

$result := New object("ok"; True; "departments"; 2; "employees"; 3; "users"; 2)
$0 := $result
