import os
from dotenv import load_dotenv
from neo4j import GraphDatabase, TrustAll

from core.ast_parser import ParsedRepo, parse_repository

load_dotenv()


class CodeGraphDB:
    def __init__(self) -> None:
        uri = os.getenv("NEO4J_URI", "bolt://localhost:7687")
        user = os.getenv("NEO4J_USER", "neo4j")
        password = os.getenv("NEO4J_PASSWORD", "password123")
        trust_all = os.getenv("NEO4J_TRUST_ALL", "false").lower() == "true"

        if uri.startswith("neo4j+s://") and trust_all:
            bolt_uri = uri.replace("neo4j+s://", "neo4j://", 1)
            self.driver = GraphDatabase.driver(
                bolt_uri,
                auth=(user, password),
                encrypted=True,
                trusted_certificates=TrustAll(),
            )
        else:
            self.driver = GraphDatabase.driver(uri, auth=(user, password))

    def close(self) -> None:
        self.driver.close()

    def clear_graph(self, session_id: str = "default") -> None:
        with self.driver.session() as session:
            session.run(
                "MATCH (n {session_id: $session_id}) DETACH DELETE n",
                session_id=session_id,
            )

    def ingest_repo(self, parsed: ParsedRepo, session_id: str = "default") -> None:
        with self.driver.session() as session:
            for file_path in parsed.files:
                session.run(
                    "MERGE (f:File {path: $path, session_id: $session_id})",
                    path=file_path,
                    session_id=session_id,
                )

            for src_file, target_module in parsed.imports:
                session.run(
                    """
                    MERGE (src:File {path: $src_file, session_id: $session_id})
                    MERGE (dst:Module {name: $target_module, session_id: $session_id})
                    MERGE (src)-[:IMPORTS]->(dst)
                    """,
                    src_file=src_file,
                    target_module=target_module,
                    session_id=session_id,
                )

            for fn in parsed.functions:
                session.run(
                    """
                    MATCH (f:File {path: $file_path, session_id: $session_id})
                    MERGE (caller:Function {name: $fn_name, session_id: $session_id})
                    SET caller.file = $file_path, caller.lineno = $lineno
                    MERGE (f)-[:DEFINES]->(caller)
                    """,
                    file_path=fn.file,
                    fn_name=fn.name,
                    lineno=fn.lineno,
                    session_id=session_id,
                )

                for callee in fn.calls:
                    session.run(
                        """
                        MATCH (caller:Function {name: $caller_name, session_id: $session_id})
                        MERGE (callee:Function {name: $callee_name, session_id: $session_id})
                        MERGE (caller)-[:CALLS]->(callee)
                        """,
                        caller_name=fn.name,
                        callee_name=callee,
                        session_id=session_id,
                    )

    def get_callers_of(self, func_name: str, session_id: str = "default") -> list[dict]:
        with self.driver.session() as session:
            result = session.run(
                """
                MATCH (caller:Function {session_id: $session_id})-[:CALLS]->(target:Function {name: $func_name, session_id: $session_id})
                WHERE caller.file IS NOT NULL
                RETURN caller.name AS caller_function, caller.file AS caller_file
                """,
                func_name=func_name,
                session_id=session_id,
            )
            return [record.data() for record in result]

    def get_graph(self, session_id: str = "default") -> dict:
        with self.driver.session() as session:
            nodes_res = session.run(
                """
                MATCH (n {session_id: $session_id})
                RETURN elementId(n) AS id, labels(n) AS labels, properties(n) AS props
                """,
                session_id=session_id,
            )
            edges_res = session.run(
                """
                MATCH (a {session_id: $session_id})-[r]->(b {session_id: $session_id})
                RETURN elementId(a) AS source, elementId(b) AS target, type(r) AS type
                """,
                session_id=session_id,
            )
            return {
                "nodes": [rec.data() for rec in nodes_res],
                "edges": [rec.data() for rec in edges_res],
            }


if __name__ == "__main__":
    parsed_data = parse_repository("sample_repo")
    db = CodeGraphDB()
    try:
        db.clear_graph("test_session")
        db.ingest_repo(parsed_data, "test_session")
        print("Callers in test_session:", db.get_callers_of("calculate_total", "test_session"))
        print("Callers in empty_session:", db.get_callers_of("calculate_total", "empty_session"))
    finally:
        db.close()