import type { approvalSheetJa } from '../ja/approval-sheet'

export const approvalSheetEs: Partial<Record<keyof typeof approvalSheetJa, string>> = {
  'approval.kind.sheet': 'Hoja',
  'approval.title.sheetEdit': 'Un agente quiere cambiar una hoja compartida públicamente',
  'approval.sheet.lead':
    'Esta hoja se comparte mediante un enlace público. Si la aprueba, las personas con el enlace también verán la hoja cambiada.',
  'approval.sheet.binding':
    'Si cambia una celda que escribe, las filas o columnas de una hoja que usa, o una hoja que renombra o elimina, o cambian el uso compartido o el título antes de que la apruebe, esta solicitud ya no se podrá usar.',
  'approval.sheet.create': 'Todo lo de abajo se coloca en la hoja vacía.',
  'approval.sheet.summary':
    'Celdas {cells} · formatos {formats} · filas +{rowsIn}/−{rowsOut} · columnas +{colsIn}/−{colsOut} · hojas +{sheetsIn}/renombradas {sheetsRenamed}/−{sheetsOut}',
  'approval.sheet.details': 'Lo que cambia ({n})',
  'approval.sheet.row': 'Cambio {n}',
  'approval.sheet.none': 'No cambia nada.',
  'approval.sheet.what.value': 'Contenido de la celda',
  'approval.sheet.what.format': 'Formato de número',
  'approval.sheet.what.style': 'Estilo de la celda',
  'approval.sheet.what.column_width': 'Ancho de columna',
  'approval.sheet.noStyle': 'Sin estilo',
  'approval.sheet.px': '{n} px',
  'approval.sheet.summaryLooks': 'Estilos {styles} · anchos de columna {widths}',
  'approval.sheet.what.insert_rows': 'Insertar filas',
  'approval.sheet.what.delete_rows': 'Eliminar filas',
  'approval.sheet.what.insert_columns': 'Insertar columnas',
  'approval.sheet.what.delete_columns': 'Eliminar columnas',
  'approval.sheet.what.add_sheet': 'Agregar una hoja',
  'approval.sheet.what.rename_sheet': 'Cambiar el nombre de una hoja',
  'approval.sheet.what.delete_sheet': 'Eliminar una hoja',
  'approval.sheet.what.clear_marks': 'Quitar las marcas de “no se puede calcular”',
  'approval.sheet.lost': 'Se eliminan con ello {n} celdas con contenido.',
  'approval.sheet.marks': '{n} marcas',
  'approval.sheet.empty': '(vacía)',
  'approval.sheet.general': 'General',
  'approval.state.approved.bodySheet': 'La hoja se cambió.',
  'approval.state.notCarriedOut.bodySheet':
    'Se recibió la aprobación, pero no pudimos confirmar que el cambio se hizo. Abra la hoja para comprobarlo y, si no cambió, pida al agente que vuelva a solicitarlo.',
  'approval.invalid.content_changed_sheet':
    'Después de la solicitud, se cambió una celda que escribe, las filas o columnas de una hoja que usa, o una hoja que renombra o elimina.',
}
