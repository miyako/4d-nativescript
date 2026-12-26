Class extends DataClass

exposed Function mobileSearch($filter : Text; $top : Integer) -> $result : EntitySelection
    $result := This.query($filter; $top)
