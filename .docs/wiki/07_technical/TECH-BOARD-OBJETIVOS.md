# Lectura acotada de objetivos

El cliente ofrece `objectives.list` para filtrar notas vivas con `kind=note` e `intake=scope` de una página nativa de mensajes de un canal. Incluye notas que no son raíz y conserva el cursor de la lectura subyacente. Sin cursor inicial la lectura nativa devuelve la página más reciente, no un historial completo.

`objectives.tasks` examina una página nativa de tareas del mismo canal y compara tokens completos y deduplicados de `goal` con el ID de la nota. No modifica el filtro genérico de etiquetas ni la semántica de `needs`. La página filtrada puede estar vacía aun cuando existan más resultados; `scanned` permite continuar. Antes de listar tareas vuelve a leer la nota en vista compacta y exige el mismo canal y revisión, con etiquetas válidas y sin borrar.

Inspector permite seleccionar un canal, abrir notas de la página y examinar tareas con vínculos directos. Los vínculos desde tareas muestran referencias sin verificar. No se resuelven índices históricos `scope_index` ni `scope_root`; se informa expresamente de esta limitación y no se infieren objetivos del texto. Una página vacía no demuestra la ausencia de tareas ni de objetivos anteriores.
