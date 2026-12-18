import sys
from pathlib import Path
from pdf2docx import Converter


def main():
    if len(sys.argv) != 3:
        raise SystemExit('Uso: pdf_to_word.py entrada.pdf salida.docx')

    source = Path(sys.argv[1])
    destination = Path(sys.argv[2])

    if not source.is_file():
        raise FileNotFoundError('No se encontró el PDF de entrada.')

    converter = Converter(str(source))
    try:
        # Priorizar la conservación de la geometría de la página.
        # El valor predeterminado 0.5 reduce los márgenes superior e inferior.
        # Usar 1.0 evita esa reducción automática.
        converter.convert(
            str(destination),
            page_margin_factor_top=1.0,
            page_margin_factor_bottom=1.0,
            ignore_page_error=False,
            raw_exceptions=True,
            parse_lattice_table=True,
            parse_stream_table=True,
        )
    finally:
        converter.close()

    if not destination.is_file() or destination.stat().st_size < 100:
        raise RuntimeError('No se pudo crear un archivo DOCX válido.')


if __name__ == '__main__':
    main()
