// Illustrative entity class skeleton. Expose class functions for REST in the
// 4D project settings and verify the generated path with a real server.
Class extends Entity

// Example entity-scope function:
//   POST /rest/Customer(1)/recalcCustomer
Function recalcCustomer($limit : Integer) : Real
	// TODO: calculate a real value from This and $limit.
	return 0
End function
