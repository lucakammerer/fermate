# Pipelining

- Die fünf Stufen der klassischen Pipeline >>1.
  - IF: Befehl holen
  - ID: Befehl dekodieren, Register lesen
  - EX: rechnen
  - MEM: auf den Speicher zugreifen
  - WB: Ergebnis zurückschreiben
- Data Hazard >> Ein Befehl braucht ein Ergebnis, das noch nicht fertig ist
- Control Hazard >> Nach einem Sprung steht noch nicht fest, welcher Befehl folgt
- Structural Hazard >> Zwei Befehle brauchen im selben Takt dieselbe Einheit
- Forwarding >> Ein Ergebnis geht direkt an die nächste Rechnung, ohne den Umweg über die Register
- Warum reicht Forwarding nach einem `lw` nicht immer? >> Der Wert steht erst nach MEM bereit, ein Takt Pause bleibt
- Takte für $n$ Befehle bei $k$ Stufen ohne Pausen >> $k + n - 1$
- Eine Pipeline erhöht den {{Durchsatz}}, nicht die Dauer eines einzelnen Befehls.

Mehr zum Speicherzugriff in [[Caches]].
