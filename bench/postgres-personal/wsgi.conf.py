def post_worker_init(worker):
    import app_lab

    if app_lab.engine == "postgres":
        app_lab.postgres_pool().wait(timeout=10)
