// Illustrative datastore class skeleton. Review for your 4D version and
// security requirements before exposing it to REST.
Class extends DataStoreImplementation

// Used by Force Login mode:
//   POST /rest/$catalog/authentify
// Body is a positional array; expose this method according to the project's
// REST settings. The default SDK checker accepts { success: true }.
Function authentify($name : Text; $password : Text) : Object
	var $result : Object
	$result := New object
	$result.success := False
	$result.userId := Null

	// TODO: replace with a real directory/privilege check.
	If (Length($name) > 0 && Length($password) > 0)
		$result.success := True
		$result.userId := $name
	End if

	return $result
End function

// Example datastore-scope function:
//   POST /rest/$catalog/rebuildDashboard
Function rebuildDashboard($since : Variant) : Integer
	// TODO: implement a real, non-destructive operation.
	return 0
End function
