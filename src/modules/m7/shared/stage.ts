// 포장 단계 어휘. bom·supply-rule·mrp가 함께 쓰는 값이라 shared에 둡니다(supply-rule이 bom을 import하지 않게).
export type PackagingStage = "CONTENT" | "PRIMARY" | "POUCH" | "UNIT_BOX" | "INNER_BOX" | "OUTER_BOX" | "SHIPPING_UNIT";
