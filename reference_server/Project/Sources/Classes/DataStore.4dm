// Reference DataStore class. The authentify function is the only entry point
// from a guest session in force-login mode. It uses per-user password hashes
// from the disposable Users table and establishes application privileges.
Class extends DataStoreImplementation

exposed Function authentify($credentials : Object) -> $result : Object
    If ($credentials = Null)
        $result := New object("success"; False; "error"; "Invalid credentials")
        return $result
    End if
    var $username : Text
    var $password : Text
    $username := String($credentials.name)
    If ($username = "")
        $username := String($credentials.username)
    End if
    $password := String($credentials.password)
    If ($username = "")
        $result := New object("success"; False; "error"; "Invalid credentials")
        return $result
    End if
    // Classic query avoids relying on ORDA data privileges during login.
    QUERY([Users]; [Users]username = $username)
    If (Records in selection([Users]) = 1)
        If ([Users]active)
            If (Verify password hash($password; [Users]passwordHash))
                Session.setPrivileges(New object("roles"; [Users]role))
                $result := New object("success"; True; "userId"; String([Users]ID); "username"; [Users]username; "privilege"; [Users]role)
                return $result
            End if
        End if
    End if
    $result := New object("success"; False; "error"; "Invalid credentials")
    return $result

exposed Function mobileCapabilities() -> $result : Object
    $result := New object("apiVersion"; "1.0.0"; "features"; New collection("mobileCapabilities"; "pushMobileMutations"; "pullMobileChanges"))

exposed Function pushMobileMutations($args : Object) -> $result : Object
    // Starter deduplicating inbox. Replace with the application's real mutation
    // application/conflict logic and durable change feed before using it in
    // production offline sync.
    var $mutations : Collection
    var $accepted : Collection
    var $mutation : Object
    var $existing : EntitySelection
    $mutations := New collection()
    If (($args # Null) & ($args.mutations # Null))
        $mutations := $args.mutations
    End if
    $accepted := New collection()
    For each ($mutation; $mutations)
        $existing := ds.MobileMutations.query("mutationId = :1"; String($mutation.mutationId))
        If ($existing.length = 0)
            var $record : Entity
            $record := ds.MobileMutations.new()
            $record.mutationId := String($mutation.mutationId)
            $record.payload := JSON Stringify($mutation)
            $record.status := "accepted"
            $record.save()
        End if
        $accepted.push(New object("mutationId"; String($mutation.mutationId)))
    End for each
    $result := New object("accepted"; $accepted; "conflicts"; New collection(); "errors"; New collection())

exposed Function pullMobileChanges($args : Object) -> $result : Object
    // No entity change feed or tombstones are implemented in this starter.
    // Returning an empty page is deliberately not a delta-sync claim.
    $result := New object("cursor"; $args.cursor; "changes"; New collection(); "tombstones"; New collection(); "hasMore"; False)
