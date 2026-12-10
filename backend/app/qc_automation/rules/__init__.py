from .r1_title_block import check_r1
from .r2_consistency import check_r2
from .r3_sheet_number import check_r3
from .r4_drawing_id import check_r4
from .r5_scale import check_r5
from .r6_arch_ref import check_r6
from .b1_material_hardware import check_b1

__all__ = [
    'check_r1',
    'check_r2',
    'check_r3',
    'check_r4',
    'check_r5',
    'check_r6',
    'check_b1',
]
